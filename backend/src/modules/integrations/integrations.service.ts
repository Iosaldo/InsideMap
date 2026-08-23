import { randomBytes } from "node:crypto";

import { Inject, Injectable, Logger } from "@nestjs/common";

import { AppError } from "../../common/errors/app-error";
import {
  AUDIT_LOG,
  CLOCK,
  EVENT_REPOSITORY,
  ID_GENERATOR,
  INTEGRATION_REPOSITORY,
  type AuditLog,
  type Clock,
  type EventRepository,
  type IdGenerator,
  type IntegrationCategory,
  type IntegrationRecord,
  type IntegrationRepository,
  type IntegrationState,
} from "../../ports";
import type { RequestOrigin } from "../auth/auth.service";
import { ingestionLagMs } from "../../domain/events/canonical-event";
import { CATALOGUE, findCatalogueEntry, type CatalogueEntry } from "./catalogue";
import { ApiKeyService } from "../auth/api-key.service";
import { AppConfigService } from "../../config/config.service";

/**
 * Integrations, and their lifecycle.
 *
 * One thing this module deliberately does not have is a "sync" operation. The
 * platform is push-based: providers deliver events to a signed webhook endpoint,
 * and there is nothing on our side to pull. A Sync button that reported success
 * without doing anything would be worse than its absence — an operator would
 * press it when data looked stale and conclude the integration was fine.
 *
 * What `test` does instead is answer the question an operator actually has:
 * is this credential live, and has anything arrived through it recently. Both
 * are things the platform genuinely knows.
 */

/** How recently an event must have arrived for an integration to look healthy. */
const HEALTHY_WINDOW_MS = 60 * 60 * 1000;

/** Beyond this with no delivery, a connected integration is reported degraded. */
const STALE_WINDOW_MS = 24 * 60 * 60 * 1000;

export type IntegrationHealth = "normal" | "warning" | "critical" | "unknown";

export interface IntegrationView {
  id: string;
  name: string;
  vendor: string;
  category: IntegrationCategory;
  state: IntegrationState;
  health: IntegrationHealth;
  description: string;
  connectedAt: number | null;
  lastEventAt: number | null;
  /** Null when the integration has never delivered — not zero deliveries. */
  eventsProcessed24h: number | null;
  errorRatePct: number | null;
  ingestLagSeconds: number | null;
  mappedProcesses: string[];
  /** Never includes credential material. See the class comment. */
  settings: Record<string, unknown>;
}

export interface CatalogueView extends CatalogueEntry {
  /** A row exists for this vendor, in any state. See `catalogue()`. */
  connected: boolean;
  /** The existing integration, so the console can link to it instead of offering to add it. */
  integrationId: string | null;
}

/**
 * The reply to connecting a source.
 *
 * `signingSecret` is returned here and never again — no read path carries it,
 * and there is no endpoint that reveals it later. Losing it means rotating the
 * credential, which is the correct trade: a secret a console can re-display is
 * a secret sitting in every session that ever loads that screen.
 */
export interface CreatedIntegration {
  integration: IntegrationView;
  webhookUrl: string;
  signingSecret: string;
}

export interface ConnectivityReport {
  integrationId: string;
  state: IntegrationState;
  health: IntegrationHealth;
  /** What the platform can actually assert, in the operator's words. */
  findings: string[];
  lastEventAt: number | null;
  checkedAt: number;
}

@Injectable()
export class IntegrationsService {
  private readonly logger = new Logger(IntegrationsService.name);

  constructor(
    @Inject(INTEGRATION_REPOSITORY) private readonly integrations: IntegrationRepository,
    @Inject(EVENT_REPOSITORY) private readonly events: EventRepository,
    @Inject(AUDIT_LOG) private readonly audit: AuditLog,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    private readonly apiKeys: ApiKeyService,
    private readonly config: AppConfigService,
  ) {}

  async list(
    organizationId: string,
    filters: { states?: IntegrationState[]; categories?: IntegrationCategory[] },
  ): Promise<IntegrationView[]> {
    const integrations = await this.integrations.list(organizationId, filters);
    const now = this.clock.now();

    // One event query for the whole page rather than one per integration.
    const deliveries = await this.deliveriesByVendor(organizationId, now);

    return integrations.map((integration) => this.toView(integration, deliveries, now));
  }

  /**
   * The connector catalogue, marked with what this organization already has.
   *
   * `connected` means a row exists for that vendor in any state, not that it is
   * currently delivering — the flag exists to stop the console offering to add a
   * second copy of something already present, and a disconnected integration is
   * reconnected rather than created again.
   */
  async catalogue(organizationId: string): Promise<CatalogueView[]> {
    const existing = await this.integrations.list(organizationId, {});
    const byVendor = new Map(existing.map((integration) => [integration.vendor, integration]));

    return CATALOGUE.map((entry) => {
      const match = byVendor.get(entry.vendor);
      return {
        vendor: entry.vendor,
        name: entry.name,
        category: entry.category,
        description: entry.description,
        connected: match !== undefined,
        integrationId: match?.id ?? null,
      };
    });
  }

  /**
   * Connects a source from the catalogue.
   *
   * What this can honestly do is bounded by how the platform receives data:
   * providers push to a signed webhook, and we hold no outbound credential for
   * them. So connecting mints the credential a delivery will authenticate with
   * and hands back the endpoint and signing secret — the operator finishes the
   * job at the provider. It deliberately does not call out to anyone, because a
   * check that only reached ourselves would pass no matter what.
   *
   * The signing secret appears in this return value and nowhere else, ever.
   */
  async create(
    organizationId: string,
    input: { vendor: string; name?: string; externalId?: string },
    origin: RequestOrigin,
    actorUserId: string,
  ): Promise<CreatedIntegration> {
    const entry = findCatalogueEntry(input.vendor);
    if (!entry) {
      throw AppError.validation(
        "Unknown connector",
        `"${input.vendor}" is not in the catalogue. Read /integrations/catalogue for what can be connected.`,
      );
    }

    const now = this.clock.now();
    const credential = this.apiKeys.issue();
    // Separate from the API key: the key authenticates our own callers, while
    // this signs a third party's payload. One secret doing both would mean
    // revoking a leaked provider secret also cut off first-party ingestion.
    const webhookSecret = randomBytes(32).toString("base64url");
    const apiKeyId = this.ids.generate("key");

    const result = await this.integrations.create({
      integration: {
        id: this.ids.generate("int"),
        organizationId,
        name: input.name?.trim() || entry.name,
        vendor: entry.vendor,
        category: entry.category,
        // Connected, not disconnected: the credential is live from this moment
        // and refusing the deliveries it authenticates would be a lie. Health
        // stays `unknown` until something actually arrives, which is the honest
        // reading of a source nobody has sent through yet.
        state: "connected",
        description: entry.description,
        externalId: input.externalId?.trim() || null,
        apiKeyId,
        settings: {},
        connectedAt: now,
        lastEventAt: null,
        disconnectedAt: null,
        createdAt: now,
      },
      apiKey: {
        id: apiKeyId,
        organizationId,
        name: `${entry.name} webhook`,
        prefix: credential.prefix,
        hash: credential.hash,
        // Exactly what an inbound delivery needs and nothing more. A webhook
        // credential that could also read the organization's data would turn a
        // leaked provider secret into a full breach.
        scopes: ["events:write"],
        createdAt: now,
        webhookSecret,
      },
    });

    if (!result.created) {
      throw AppError.integrationExists(entry.name);
    }

    await this.recordAudit(
      { organizationId, actorUserId, origin },
      "integration.created",
      result.integration.id,
      "success",
      { name: result.integration.name, vendor: result.integration.vendor },
      now,
    );

    const deliveries = await this.deliveriesByVendor(organizationId, now);

    return {
      integration: this.toView(result.integration, deliveries, now),
      webhookUrl: `${this.publicApiUrl()}/webhooks/${entry.vendor}/${credential.prefix}`,
      signingSecret: webhookSecret,
    };
  }

  /**
   * The base a provider posts to.
   *
   * Falls back to the local bind address so development works with no extra
   * configuration, but that value is only correct when the API is genuinely
   * reachable there — see `PUBLIC_API_URL`.
   */
  private publicApiUrl(): string {
    const configured = this.config.get("PUBLIC_API_URL");
    if (configured) return configured.replace(/\/+$/, "");

    return `http://localhost:${this.config.get("PORT")}${this.config.get("API_BASE_PATH")}`;
  }

  async find(organizationId: string, id: string): Promise<IntegrationView> {
    const integration = await this.requireIntegration(organizationId, id);
    const now = this.clock.now();
    const deliveries = await this.deliveriesByVendor(organizationId, now);

    return this.toView(integration, deliveries, now);
  }

  /**
   * Reports what the platform knows about an integration's connectivity.
   *
   * Deliberately not a probe of the provider: we hold no outbound credential
   * for most of them, and a check that always succeeds because it only calls
   * ourselves would be worthless. Every finding below is a statement about
   * observed deliveries, which is a fact rather than an inference.
   */
  async test(organizationId: string, id: string): Promise<ConnectivityReport> {
    const integration = await this.requireIntegration(organizationId, id);
    const now = this.clock.now();
    const deliveries = await this.deliveriesByVendor(organizationId, now);
    const observed = deliveries.get(integration.vendor);

    const findings: string[] = [];

    if (integration.apiKeyId === null) {
      findings.push("No credential is attached, so no delivery can authenticate.");
    }

    if (integration.state === "disconnected") {
      findings.push("The integration is disconnected; deliveries are not being accepted.");
    }

    if (!observed || observed.total === 0) {
      findings.push(
        integration.lastEventAt === null
          ? "Nothing has ever been delivered through this integration."
          : "Nothing has been delivered in the last 24 hours.",
      );
    } else {
      findings.push(`${observed.total} events observed in the last 24 hours.`);
      if (observed.failures > 0) {
        findings.push(`${observed.failures} of them reported a failure outcome.`);
      }
    }

    return {
      integrationId: integration.id,
      state: integration.state,
      health: this.healthOf(integration, observed, now),
      findings,
      lastEventAt: integration.lastEventAt,
      checkedAt: now,
    };
  }

  /**
   * Moves an integration between lifecycle states.
   *
   * Connect and reconnect are the same transition — reconnect is simply connect
   * applied to something that was disconnected — so they are one operation
   * rather than two that could drift apart.
   */
  async setState(
    organizationId: string,
    id: string,
    state: IntegrationState,
    origin: RequestOrigin,
    actorUserId: string,
  ): Promise<IntegrationView> {
    const before = await this.requireIntegration(organizationId, id);
    const now = this.clock.now();

    const updated = await this.integrations.setState(organizationId, id, state, now);
    if (!updated) throw AppError.notFound("integration");

    await this.recordAudit(
      { organizationId, actorUserId, origin },
      `integration.${state === "connected" ? "connected" : "disconnected"}`,
      updated.id,
      "success",
      { name: updated.name, from: before.state, to: state },
      now,
    );

    const deliveries = await this.deliveriesByVendor(organizationId, now);
    return this.toView(updated, deliveries, now);
  }

  async remove(
    organizationId: string,
    id: string,
    origin: RequestOrigin,
    actorUserId: string,
  ): Promise<void> {
    const integration = await this.requireIntegration(organizationId, id);
    const now = this.clock.now();

    const removed = await this.integrations.remove(organizationId, id, now);
    if (!removed) throw AppError.notFound("integration");

    await this.recordAudit(
      { organizationId, actorUserId, origin },
      "integration.deleted",
      id,
      "success",
      { name: integration.name, vendor: integration.vendor },
      now,
    );
  }

  private async requireIntegration(organizationId: string, id: string): Promise<IntegrationRecord> {
    const integration = await this.integrations.find(organizationId, id);
    if (!integration) throw AppError.notFound("integration");
    return integration;
  }

  /**
   * Observed deliveries in the last 24 hours, grouped by the source that sent
   * them.
   *
   * Events carry a `source`, which is the vendor name an adapter stamped on
   * them, so this is the join between an integration row and the traffic it
   * actually produced.
   */
  private async deliveriesByVendor(
    organizationId: string,
    now: number,
  ): Promise<Map<string, DeliveryStats>> {
    const page = await this.events.list({
      organizationId,
      from: now - STALE_WINDOW_MS,
      to: now,
      limit: 1_000,
    });

    const stats = new Map<string, DeliveryStats>();

    for (const event of page.items) {
      const current = stats.get(event.source) ?? {
        total: 0,
        failures: 0,
        lagSumMs: 0,
        lastEventAt: 0,
      };

      current.total += 1;
      if (event.outcome === "failure" || event.outcome === "timeout") current.failures += 1;
      current.lagSumMs += ingestionLagMs(event);
      current.lastEventAt = Math.max(current.lastEventAt, event.timestamp);

      stats.set(event.source, current);
    }

    return stats;
  }

  private toView(
    integration: IntegrationRecord,
    deliveries: Map<string, DeliveryStats>,
    now: number,
  ): IntegrationView {
    const observed = deliveries.get(integration.vendor);

    return {
      id: integration.id,
      name: integration.name,
      vendor: integration.vendor,
      category: integration.category,
      state: integration.state,
      health: this.healthOf(integration, observed, now),
      description: integration.description ?? "",
      connectedAt: integration.connectedAt,
      lastEventAt: integration.lastEventAt,
      // Null, not zero, when nothing has ever arrived: an integration nobody has
      // wired up yet and one that is delivering nothing right now are different
      // situations, and zero would read as a measurement of the second.
      eventsProcessed24h: observed ? observed.total : integration.lastEventAt === null ? null : 0,
      errorRatePct: observed && observed.total > 0 ? (observed.failures / observed.total) * 100 : null,
      ingestLagSeconds:
        observed && observed.total > 0 ? observed.lagSumMs / observed.total / 1000 : null,
      mappedProcesses: integration.mappedProcessIds,
      // `settings` is non-secret by construction — the schema keeps credential
      // material on the ApiKey row — but it is passed through rather than
      // spread, so a future column cannot leak into a response by accident.
      settings: { ...integration.settings },
    };
  }

  /**
   * Health, from observed deliveries rather than from the stored state.
   *
   * The state column says what an operator configured; health says what is
   * actually happening. An integration marked connected that has delivered
   * nothing for a day is degraded, and reporting it as healthy because a column
   * says `CONNECTED` is the failure this product exists to catch.
   */
  private healthOf(
    integration: IntegrationRecord,
    observed: DeliveryStats | undefined,
    now: number,
  ): IntegrationHealth {
    if (integration.state === "disconnected") return "unknown";
    if (integration.state === "error") return "critical";

    if (!observed || observed.total === 0) {
      // Never delivered: nothing is known, rather than something being wrong.
      return integration.lastEventAt === null ? "unknown" : "warning";
    }

    const failureRate = observed.failures / observed.total;
    if (failureRate > 0.1) return "critical";

    const silentFor = now - observed.lastEventAt;
    if (silentFor > STALE_WINDOW_MS) return "warning";
    if (silentFor > HEALTHY_WINDOW_MS && failureRate > 0) return "warning";

    return "normal";
  }

  private async recordAudit(
    context: { organizationId: string; actorUserId: string; origin: RequestOrigin },
    action: string,
    resourceId: string,
    status: "success" | "failure" | "denied",
    metadata: Record<string, string>,
    at: number,
  ): Promise<void> {
    try {
      await this.audit.record({
        id: this.ids.generate("aud"),
        organizationId: context.organizationId,
        actorUserId: context.actorUserId,
        actorApiKeyId: null,
        actorEmail: null,
        actorName: "unknown",
        action,
        resourceType: "integration",
        resourceId,
        status,
        ip: context.origin.ip,
        userAgent: context.origin.userAgent,
        requestId: context.origin.requestId,
        metadata,
        occurredAt: at,
      });
    } catch (error) {
      this.logger.warn({ error }, "audit write failed");
    }
  }
}

interface DeliveryStats {
  total: number;
  failures: number;
  lagSumMs: number;
  lastEventAt: number;
}
