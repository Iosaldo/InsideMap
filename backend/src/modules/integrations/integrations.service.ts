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
