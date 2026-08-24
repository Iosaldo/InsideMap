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
import {
  CATALOGUE,
  findCatalogueEntry,
  MANAGED_SETTING_KEYS,
  type CatalogueEntry,
} from "./catalogue";
import { SourceAdapterRegistry } from "../../domain/events/adapters/source-adapter";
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

/**
 * Why a catalogued vendor cannot be connected.
 *
 * Said in terms of what would happen rather than what is missing internally: an
 * operator does not care which adapter is unregistered, only that connecting
 * would produce a source that receives nothing.
 */
const UNAVAILABLE_REASON =
  "InsideMap cannot read this system's events yet. Connecting it would create a source that " +
  "never receives anything, so the connector is listed but not offered.";

export type IntegrationHealth = "normal" | "warning" | "critical" | "unknown";

export interface IntegrationView {
  id: string;
  name: string;
  vendor: string;
  category: IntegrationCategory;
  state: IntegrationState;
  health: IntegrationHealth;
  description: string;
  /**
   * What this integration reads from at the provider — a repository, a workspace.
   *
   * Null on an authorized integration means the operator granted access but has
   * not chosen a resource yet, which is the state the console offers to finish.
   */
  externalId: string | null;
  /**
   * What this vendor is pointed at, in the operator's words — "repository" —
   * or null when it does not connect by authorization at all.
   *
   * Carries two facts in one field on purpose: null means the manual handover
   * path, and a non-null value with a null `externalId` means authorized but not
   * yet finished. The console needs both to know which button to offer, and
   * deriving them from the catalogue costs nothing — it is a static list.
   */
  resourceLabel: string | null;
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
  /**
   * Whether the ingestion pipeline can actually normalize this vendor's payloads.
   *
   * Derived from the registered adapters rather than declared, so the catalogue
   * cannot advertise a connector the pipeline would reject. See `catalogue()`.
   */
  available: boolean;
  /** Why not, in the operator's words. Null when available. */
  unavailableReason: string | null;
  /**
   * How many integrations this organization already has for the vendor.
   *
   * Separate from `connected` because the two answer different questions: this
   * is a fact, while `connected` is a decision about whether to offer another.
   * A vendor authorized per resource can be connected many times over.
   */
  connectedCount: number;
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
    private readonly adapters: SourceAdapterRegistry,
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

    const countByVendor = new Map<string, number>();
    for (const integration of existing) {
      countByVendor.set(integration.vendor, (countByVendor.get(integration.vendor) ?? 0) + 1);
    }

    return CATALOGUE.map((entry) => {
      const match = byVendor.get(entry.vendor);
      const available = this.isAvailable(entry.vendor);

      return {
        ...entry,
        /*
          `connected` hides the Connect button, so what it means differs by how a
          vendor connects.

          A vendor authorized at the provider distinguishes its rows by
          `externalId` — one per repository — so a connected one must still offer
          to connect another. A manually configured vendor has no externalId to
          separate rows by, so a second would collide on the unique index and one
          is genuinely the limit.
        */
        connected: entry.oauth ? false : match !== undefined,
        integrationId: match?.id ?? null,
        available,
        unavailableReason: available ? null : UNAVAILABLE_REASON,
        connectedCount: countByVendor.get(entry.vendor) ?? 0,
      };
    });
  }

  /**
   * Whether the ingestion pipeline can normalize this vendor.
   *
   * Asked of the adapter registry rather than a list maintained beside it. The
   * catalogue previously advertised five connectors with no adapter, each of
   * which minted a webhook URL that answered `unsupported_source` forever;
   * deriving the answer means the two cannot drift apart again.
   */
  private isAvailable(vendor: string): boolean {
    return this.adapters.resolve(vendor) !== null;
  }

  /** Refuses a vendor the pipeline could not receive from. */
  assertAvailable(entry: CatalogueEntry): void {
    if (this.isAvailable(entry.vendor)) return;

    throw AppError.validation(`${entry.name} cannot be connected yet`, UNAVAILABLE_REASON);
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
    input: {
      vendor: string;
      name?: string;
      externalId?: string;
      /**
       * What the row starts as. Defaults to connected, which is right for the
       * manual handover: the credential is live the moment it is minted.
       *
       * The authorization flow passes `disconnected` instead, because at that
       * point the operator has granted access but chosen nothing to read from,
       * and a row claiming to be connected to no repository would be a lie the
       * console then has to explain.
       */
      state?: IntegrationState;
    },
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

    // Refused here too, not only in the console: an API that creates what the UI
    // will not offer is still an API that creates something broken.
    this.assertAvailable(entry);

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
        state: input.state ?? "connected",
        description: entry.description,
        externalId: input.externalId?.trim() || null,
        apiKeyId,
        settings: {},
        connectedAt: (input.state ?? "connected") === "connected" ? now : null,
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
  publicApiUrl(): string {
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

  /**
   * Edits what an operator can honestly change from the console.
   *
   * Not the lifecycle — that is `setState`, which owns `state` and the two
   * timestamps that have to agree with it — and not credentials, which live on
   * the ApiKey row and are rotated rather than edited. What is left is the
   * display name and the non-secret provider settings.
   */
  async update(
    organizationId: string,
    id: string,
    patch: { name?: string; settings?: Record<string, unknown> },
    origin: RequestOrigin,
    actorUserId: string,
  ): Promise<IntegrationView> {
    const before = await this.requireIntegration(organizationId, id);
    const now = this.clock.now();

    // Settings the authorization flow owns are refused rather than silently
    // preserved: an operator who edited `subscriptionId` would leave a webhook
    // at the provider that InsideMap can no longer find, and therefore can never
    // remove. Saying so beats a field that appears to save and does not.
    if (patch.settings) {
      const managed = MANAGED_SETTING_KEYS.filter(
        (key) =>
          key in before.settings && !Object.is(patch.settings?.[key], before.settings[key]),
      );

      if (managed.length > 0) {
        throw AppError.validation(
          "Those settings are managed by the connection",
          `${managed.join(" and ")} record what this integration is subscribed to at the provider. Reconnect it to change them.`,
        );
      }
    }

    const updated = await this.integrations.update(organizationId, id, patch);
    if (!updated) throw AppError.notFound("integration");

    await this.recordAudit(
      { organizationId, actorUserId, origin },
      "integration.updated",
      updated.id,
      "success",
      // Which fields changed, not what they now hold: the values are operator
      // supplied and the audit trail is not the place to copy them into.
      { name: updated.name, fields: Object.keys(patch).sort().join(",") },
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
    // Counted by the store. This used to page the newest 1,000 events and tally
    // them here, which meant a tenant delivering more than that in a day was
    // shown figures computed from an arbitrary slice — the busiest integrations,
    // the ones whose metrics matter most, were the ones reported wrongly.
    const rows = await this.events.deliveryStatsBySource(
      organizationId,
      now - STALE_WINDOW_MS,
      now,
    );

    return new Map(
      rows.map((row) => [
        row.source,
        {
          total: row.total,
          failures: row.failures,
          avgLagMs: row.avgLagMs,
          lastEventAt: row.lastEventAt,
        },
      ]),
    );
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
      externalId: integration.externalId,
      resourceLabel: findCatalogueEntry(integration.vendor)?.oauth?.resourceLabel ?? null,
      connectedAt: integration.connectedAt,
      lastEventAt: integration.lastEventAt,
      // Null, not zero, when nothing has ever arrived: an integration nobody has
      // wired up yet and one that is delivering nothing right now are different
      // situations, and zero would read as a measurement of the second.
      eventsProcessed24h: observed ? observed.total : integration.lastEventAt === null ? null : 0,
      errorRatePct: observed && observed.total > 0 ? (observed.failures / observed.total) * 100 : null,
      ingestLagSeconds: observed && observed.total > 0 ? observed.avgLagMs / 1000 : null,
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

/**
 * One vendor's observed deliveries, as the store aggregated them.
 *
 * Carries a mean rather than a running sum because the sum only ever existed to
 * be divided, and it was only available because the caller was holding every
 * event in memory — which is precisely what this no longer does.
 */
interface DeliveryStats {
  total: number;
  failures: number;
  avgLagMs: number;
  lastEventAt: number;
}
