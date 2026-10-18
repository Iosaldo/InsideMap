import { Inject, Injectable, Logger } from "@nestjs/common";

import { AppError } from "../../common/errors/app-error";
import { ConnectorRegistry } from "./connectors/connector.registry";
import {
  ConnectorError,
  connectorCanSync,
  type ConnectorContext,
  type ConnectorProvider,
} from "./connectors/connector";
import { IngestionService } from "../ingestion/ingestion.service";
import { AppConfigService } from "../../config/config.service";
import { runWithRls } from "../../infrastructure/prisma/rls-context";
import type { AppConfig } from "../../config/configuration";
import {
  CircuitBreaker,
  connectorCircuitKey,
} from "../../infrastructure/resilience/circuit-breaker";
import type { RequestOrigin } from "../auth/auth.service";
import type { TenantContext } from "../auth/tenant-context";
import {
  AUDIT_LOG,
  CLOCK,
  ID_GENERATOR,
  INTEGRATION_CREDENTIAL_REPOSITORY,
  INTEGRATION_REPOSITORY,
  INTEGRATION_RESOURCE_REPOSITORY,
  INTEGRATION_SYNC_REPOSITORY,
  type AuditLog,
  type Clock,
  type IdGenerator,
  type IntegrationCredentialRepository,
  type IntegrationRecord,
  type IntegrationRepository,
  type IntegrationResourceRepository,
  type IntegrationSyncRecord,
  type IntegrationSyncRepository,
} from "../../ports";

/**
 * Connector lifecycle that is not HTTP.
 *
 * Token refresh, initial sync jobs, and polling share one tenant-aware path
 * into ingest and the same circuit breaker as the OAuth flow.
 * `IntegrationsOAuthService` still owns the three-leg authorize dance.
 */

const REFRESH_SKEW_MS = 5 * 60 * 1000;
const TICK_MS = 15_000;

export interface EnqueuedSync {
  id: string;
  kind: "initial" | "incremental";
  status: "pending";
}

@Injectable()
export class ConnectorLifecycleService {
  private readonly logger = new Logger(ConnectorLifecycleService.name);

  constructor(
    private readonly registry: ConnectorRegistry,
    private readonly ingestion: IngestionService,
    private readonly config: AppConfigService,
    private readonly circuits: CircuitBreaker,
    @Inject(INTEGRATION_REPOSITORY) private readonly integrations: IntegrationRepository,
    @Inject(INTEGRATION_CREDENTIAL_REPOSITORY)
    private readonly credentials: IntegrationCredentialRepository,
    @Inject(INTEGRATION_RESOURCE_REPOSITORY)
    private readonly resources: IntegrationResourceRepository,
    @Inject(INTEGRATION_SYNC_REPOSITORY) private readonly syncs: IntegrationSyncRepository,
    @Inject(AUDIT_LOG) private readonly audit: AuditLog,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
  ) {}

  async enqueueSync(
    organizationId: string,
    integrationId: string,
    kind: "initial" | "incremental",
    origin: RequestOrigin,
    actorUserId: string,
  ): Promise<EnqueuedSync> {
    const integration = await this.require(organizationId, integrationId);
    const connector = this.registry.get(integration.vendor);
    if (!connector || !connectorCanSync(connector)) {
      throw AppError.validation(
        "This connector does not pull",
        `${integration.name} only receives events the provider pushes. There is nothing to sync.`,
      );
    }

    if (integration.state === "disconnected") {
      throw AppError.invalidState("integration", "disconnected", "synced");
    }

    const now = this.clock.now();
    const sync = await this.syncs.create({
      id: this.ids.generate("syn"),
      organizationId,
      integrationId,
      kind,
      cursor: null,
      createdAt: now,
    });

    await this.recordAudit(organizationId, actorUserId, origin, "integration.sync.started", integrationId, {
      kind,
      vendor: integration.vendor,
    });

    return { id: sync.id, kind: sync.kind, status: "pending" };
  }

  async listSyncs(organizationId: string, integrationId: string): Promise<IntegrationSyncRecord[]> {
    await this.require(organizationId, integrationId);
    return this.syncs.list(organizationId, integrationId);
  }

  /**
   * One pass over pending syncs, due refreshes, and pollable connectors.
   *
   * Tests call this directly. The worker loops it.
   */
  async tick(): Promise<{ refreshes: number; syncs: number; polls: number }> {
    const refreshes = await this.refreshDue();
    const syncs = await this.drainPendingSyncs();
    const polls = await this.pollConnected();
    return { refreshes, syncs, polls };
  }

  async run(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      try {
        await this.tick();
      } catch (error) {
        this.logger.warn({ err: error }, "connector lifecycle tick failed");
      }
      await sleep(TICK_MS, signal);
    }
  }

  async probe(
    organizationId: string,
    integrationId: string,
  ): Promise<{ ok: boolean; detail: string } | null> {
    const integration = await this.require(organizationId, integrationId);
    const connector = this.registry.get(integration.vendor);
    if (!connector?.test) return null;

    const connection = await this.contextFor(integration);
    try {
      return await connector.test(connection);
    } catch (error) {
      const detail =
        error instanceof ConnectorError
          ? error.message
          : `${connector.label} could not be reached.`;
      return { ok: false, detail };
    }
  }

  /**
   * Probe a connection JSON that is not yet stored.
   *
   * Used by the wizard so a bad password is refused before it is encrypted.
   */
  async probeSecret(
    vendor: string,
    secret: string,
  ): Promise<{ ok: boolean; accountLabel: string | null; detail: string }> {
    const connector = this.registry.get(vendor);
    if (!connector?.validate) {
      throw AppError.validation(
        "This connector does not accept a connection string",
        "Only database connectors are configured this way.",
      );
    }

    try {
      const result = await connector.validate({
        organizationId: "",
        integrationId: "",
        accessToken: null,
        secret,
        resources: [],
      });
      return result;
    } catch (error) {
      const detail =
        error instanceof ConnectorError
          ? error.message
          : `${connector.label} could not be reached.`;
      return { ok: false, accountLabel: null, detail };
    }
  }

  capabilities(vendor: string): { sync: boolean } {
    const connector = this.registry.get(vendor);
    return { sync: connector ? connectorCanSync(connector) : false };
  }

  private async refreshDue(): Promise<number> {
    const due = await this.credentials.listRefreshable(this.clock.now() + REFRESH_SKEW_MS);
    let refreshed = 0;

    for (const row of due) {
      refreshed += await runWithRls({ organizationId: row.organizationId }, () => this.refreshOne(row));
    }

    return refreshed;
  }

  private async refreshOne(row: {
    integrationId: string;
    organizationId: string;
    vendor: string;
    accessToken: string;
    refreshToken: string | null;
    scopes: string[];
  }): Promise<number> {
    const connector = this.registry.get(row.vendor);
    const keys = CLIENT_CONFIG[row.vendor];
    if (!connector?.refresh || !keys || row.refreshToken === null) return 0;

    const clientIdRaw = this.config.get(keys.id);
    const clientSecretRaw = this.config.get(keys.secret);
    const clientId = typeof clientIdRaw === "string" ? clientIdRaw : undefined;
    const clientSecret = typeof clientSecretRaw === "string" ? clientSecretRaw : undefined;
    if (!clientId || !clientSecret) return 0;

    const circuit = connectorCircuitKey(row.organizationId, row.vendor);
    const now = this.clock.now();
    if (this.circuits.isOpen(circuit, now)) return 0;

    try {
      const token = await connector.refresh({
        accessToken: row.accessToken,
        refreshToken: row.refreshToken,
        clientId,
        clientSecret,
      });
      await this.credentials.save(
        row.integrationId,
        {
          accessToken: token.accessToken,
          refreshToken: token.refreshToken ?? row.refreshToken,
          expiresAt: token.expiresAt,
          scopes: token.scopes.length > 0 ? token.scopes : row.scopes,
        },
        now,
      );
      this.circuits.recordSuccess(circuit);
      return 1;
    } catch (error) {
      if (error instanceof ConnectorError && error.status === 429) {
        this.circuits.trip(circuit, now, error.retryAfterMs ?? 60_000);
      } else {
        this.circuits.recordFailure(circuit, now);
      }
      this.logger.warn(
        { err: error, integrationId: row.integrationId, vendor: row.vendor },
        "token refresh failed",
      );
      await this.recordAudit(
        row.organizationId,
        null,
        { ip: null, userAgent: null, requestId: null },
        "integration.token_refresh_failed",
        row.integrationId,
        { vendor: row.vendor },
        "failure",
      );
      return 0;
    }
  }

  private async drainPendingSyncs(): Promise<number> {
    const pending = await this.syncs.listPending(8);
    let ran = 0;

    for (const job of pending) {
      await runWithRls({ organizationId: job.organizationId }, async () => {
      const claimed = await this.syncs.markRunning(job.organizationId, job.id, this.clock.now());
      if (!claimed) return;

      const integration = await this.integrations.find(job.organizationId, job.integrationId);
      if (!integration) {
        await this.syncs.complete(job.organizationId, job.id, this.clock.now(), {
          status: "failed",
          cursor: null,
          recordsProcessed: 0,
          recordsFailed: 0,
          error: "Integration no longer exists.",
        });
        return;
      }

      const connector = this.registry.get(integration.vendor);
      ran += 1;

      try {
        const result = await this.runSync(connector, integration, claimed);
        await this.syncs.complete(job.organizationId, job.id, this.clock.now(), {
          status: "succeeded",
          cursor: result.cursor,
          recordsProcessed: result.recordsProcessed,
          recordsFailed: result.recordsFailed,
          error: null,
        });
      } catch (error) {
        const message =
          error instanceof ConnectorError
            ? error.message
            : error instanceof Error
              ? error.message
              : "Sync failed.";
        await this.syncs.complete(job.organizationId, job.id, this.clock.now(), {
          status: "failed",
          cursor: claimed.cursor,
          recordsProcessed: 0,
          recordsFailed: 0,
          error: message.slice(0, 500),
        });
        await this.recordAudit(
          job.organizationId,
          null,
          { ip: null, userAgent: null, requestId: null },
          "integration.sync.failed",
          job.integrationId,
          { vendor: integration.vendor },
          "failure",
        );
      }
      });
    }

    return ran;
  }

  private async runSync(
    connector: ConnectorProvider | null,
    integration: IntegrationRecord,
    job: IntegrationSyncRecord,
  ): Promise<{ cursor: string | null; recordsProcessed: number; recordsFailed: number }> {
    if (!connector) {
      throw new ConnectorError("This connector is not registered.", 404);
    }

    const connection = await this.contextFor(integration);
    const selected = await this.resources.listSelected(integration.organizationId, integration.id);

    if (job.kind === "initial" && connector.initialSync) {
      return connector.initialSync(
        connection,
        selected.map((resource) => ({
          id: resource.externalId,
          label: resource.name,
          description: "",
          private: false,
          type: resource.resourceType,
        })),
      );
    }

    if (connector.poll) {
      return this.ingestPoll(connector, integration, connection, job.cursor);
    }

    throw new ConnectorError("This connector does not pull.", 400);
  }

  private async ingestPoll(
    connector: ConnectorProvider,
    integration: IntegrationRecord,
    connection: ConnectorContext,
    cursor: string | null,
  ): Promise<{ cursor: string | null; recordsProcessed: number; recordsFailed: number }> {
    if (!connector.poll) {
      throw new ConnectorError("This connector does not pull.", 400);
    }

    const polled = await connector.poll(connection, cursor);
    let processed = 0;
    let failed = 0;
    for (const event of polled.events) {
      try {
        await this.ingestion.ingest(this.tenantOf(integration), integration.vendor, {
          body: event,
          headers: {},
        });
        processed += 1;
      } catch {
        failed += 1;
      }
    }
    return { cursor: polled.cursor, recordsProcessed: processed, recordsFailed: failed };
  }

  private async pollConnected(): Promise<number> {
    const rows = await this.integrations.listForOutboundWork();
    let polled = 0;

    for (const integration of rows) {
      await runWithRls({ organizationId: integration.organizationId }, async () => {
      const connector = this.registry.get(integration.vendor);
      if (!connector?.poll) return;

      const circuit = connectorCircuitKey(integration.organizationId, integration.vendor);
      const now = this.clock.now();
      if (this.circuits.isOpen(circuit, now)) return;

      try {
        const connection = await this.contextFor(integration);
        const latest = await this.syncs.latestSucceeded(
          integration.organizationId,
          integration.id,
          "incremental",
        );
        const previousCursor = latest?.cursor ?? null;
        const result = await this.ingestPoll(connector, integration, connection, previousCursor);
        const idle =
          result.recordsProcessed === 0 &&
          result.recordsFailed === 0 &&
          result.cursor === previousCursor;
        if (!idle) {
          const job = await this.syncs.create({
            id: this.ids.generate("syn"),
            organizationId: integration.organizationId,
            integrationId: integration.id,
            kind: "incremental",
            cursor: result.cursor,
            createdAt: now,
          });
          await this.syncs.markRunning(integration.organizationId, job.id, now);
          await this.syncs.complete(integration.organizationId, job.id, now, {
            status: "succeeded",
            cursor: result.cursor,
            recordsProcessed: result.recordsProcessed,
            recordsFailed: result.recordsFailed,
            error: null,
          });
        }
        this.circuits.recordSuccess(circuit);
        polled += 1;
      } catch (error) {
        if (error instanceof ConnectorError && error.status === 429) {
          this.circuits.trip(circuit, now, error.retryAfterMs ?? 60_000);
        } else {
          this.circuits.recordFailure(circuit, now);
        }
        this.logger.warn(
          { err: error, integrationId: integration.id, vendor: integration.vendor },
          "poll failed",
        );
      }
      });
    }

    return polled;
  }

  private async contextFor(integration: IntegrationRecord): Promise<ConnectorContext> {
    const credential = await this.credentials.read(integration.id);
    const selected = await this.resources.listSelected(integration.organizationId, integration.id);
    return {
      organizationId: integration.organizationId,
      integrationId: integration.id,
      accessToken: credential?.accessToken ?? null,
      secret: credential?.accessToken ?? null,
      resources: selected.map((resource) => ({
        id: resource.externalId,
        metadata: resource.metadata,
      })),
    };
  }

  private tenantOf(integration: IntegrationRecord): TenantContext {
    return {
      organizationId: integration.organizationId,
      kind: "api-key",
      apiKeyId: integration.apiKeyId ?? undefined,
      integration: {
        id: integration.id,
        vendor: integration.vendor,
        externalId: integration.externalId,
      },
      scopes: ["events:write"],
    };
  }

  private async require(organizationId: string, id: string): Promise<IntegrationRecord> {
    const integration = await this.integrations.find(organizationId, id);
    if (!integration) throw AppError.notFound("integration");
    return integration;
  }

  private async recordAudit(
    organizationId: string,
    actorUserId: string | null,
    origin: Pick<RequestOrigin, "ip" | "userAgent" | "requestId">,
    action: string,
    resourceId: string,
    metadata: Record<string, string>,
    status: "success" | "failure" = "success",
  ): Promise<void> {
    try {
      await this.audit.record({
        id: this.ids.generate("aud"),
        organizationId,
        actorUserId,
        actorApiKeyId: null,
        actorEmail: null,
        actorName: actorUserId ? "unknown" : "system",
        action,
        resourceType: "integration",
        resourceId,
        status,
        ip: origin.ip,
        userAgent: origin.userAgent,
        requestId: origin.requestId,
        metadata,
        occurredAt: this.clock.now(),
      });
    } catch (error) {
      this.logger.warn({ error }, "audit write failed");
    }
  }
}

const CLIENT_CONFIG: Record<string, { id: keyof AppConfig; secret: keyof AppConfig }> = {
  github: { id: "GITHUB_CONNECTOR_CLIENT_ID", secret: "GITHUB_CONNECTOR_CLIENT_SECRET" },
  slack: { id: "SLACK_CONNECTOR_CLIENT_ID", secret: "SLACK_CONNECTOR_CLIENT_SECRET" },
};

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}
