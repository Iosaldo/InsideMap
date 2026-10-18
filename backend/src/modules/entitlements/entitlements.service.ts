import { Inject, Injectable } from "@nestjs/common";

import { AppError } from "../../common/errors/app-error";
import { AppConfigService } from "../../config/config.service";
import type { Plan, SubscriptionStatus } from "../../domain/accounts/account";
import { WRITE_ACCESS_STATUSES } from "../../domain/accounts/account";
import {
  ACCOUNT_REPOSITORY,
  BILLING_STORE,
  CLOCK,
  EVENT_REPOSITORY,
  INTEGRATION_REPOSITORY,
  PROCESS_REPOSITORY,
  RATE_LIMITER,
  SIMULATION_REPOSITORY,
  USER_REPOSITORY,
  type AccountRepository,
  type BillingStore,
  type Clock,
  type EventRepository,
  type IntegrationRepository,
  type ProcessRepository,
  type RateLimiter,
  type SimulationRepository,
  type SubscriptionRecord,
  type UserRepository,
} from "../../ports";
import {
  applyOverrides,
  limitsFor,
  type EntitlementFeature,
  type EntitlementKey,
  type PlanLimits,
} from "./plan-limits";

const MINUTE_MS = 60_000;
/** Longer than any calendar month so a YYYY-MM key cannot reset mid-month. */
const MONTH_WINDOW_MS = 40 * 24 * 60 * 60 * 1000;

export interface EntitlementsView extends PlanLimits {
  /** Catalogue plan on the subscription (or organization, if none). */
  plan: Plan;
  /**
   * Plan whose write limits currently apply. Falls back to Free when the
   * Stripe subscription is not in a write-access status.
   */
  effectivePlan: Plan;
  status: SubscriptionStatus;
  writeAccess: boolean;
}

export interface QuotaUsage {
  used: number;
  /** `null` means the plan does not cap this resource. */
  limit: number | null;
}

/**
 * What the organization is using against the current *effective* plan, this UTC month.
 *
 * `periodEnd` is exclusive: the first millisecond of the next UTC month.
 * Event counts come from the durable log (`receivedAt`), not the Redis limiter.
 * Operational health metrics are a different surface — a missing event count
 * here is `0` ingested, not an unknown process health reading.
 */
export interface EntitlementsUsage {
  members: QuotaUsage;
  processes: QuotaUsage;
  integrations: QuotaUsage;
  eventsThisMonth: QuotaUsage;
  simulationsThisMonth: QuotaUsage;
  periodStart: number;
  periodEnd: number;
}

/**
 * Central entitlement checks.
 *
 * Controllers ask `can` / `consume` / `assert*` here. They never branch on plan
 * names. Effective limits come from the subscription row, catalogue map, and
 * per-organization overrides.
 */
@Injectable()
export class EntitlementsService {
  constructor(
    @Inject(ACCOUNT_REPOSITORY) private readonly accounts: AccountRepository,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(INTEGRATION_REPOSITORY) private readonly integrations: IntegrationRepository,
    @Inject(EVENT_REPOSITORY) private readonly events: EventRepository,
    @Inject(PROCESS_REPOSITORY) private readonly processes: ProcessRepository,
    @Inject(SIMULATION_REPOSITORY) private readonly simulations: SimulationRepository,
    @Inject(BILLING_STORE) private readonly billing: BillingStore,
    @Inject(RATE_LIMITER) private readonly limiter: RateLimiter,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly config: AppConfigService,
  ) {}

  async snapshot(organizationId: string): Promise<EntitlementsView> {
    const resolved = await this.resolve(organizationId);
    return {
      plan: resolved.plan,
      effectivePlan: resolved.effectivePlan,
      status: resolved.status,
      writeAccess: resolved.writeAccess,
      ...resolved.limits,
    };
  }

  async usage(organizationId: string): Promise<EntitlementsUsage> {
    const { limits } = await this.resolve(organizationId);
    const { start, end } = utcMonthBounds(this.clock.now());
    const [members, processRows, integrations, eventsThisMonth, simulationsThisMonth] =
      await Promise.all([
        this.users.listOrganizationMembers(organizationId),
        this.processes.list(organizationId, { includeArchived: false }),
        this.integrations.list(organizationId),
        this.events.countReceivedBetween(organizationId, start, end),
        this.simulations.countCreatedBetween(organizationId, start, end),
      ]);
    return {
      members: { used: members.length, limit: limits.members },
      processes: { used: processRows.length, limit: limits.processes },
      integrations: { used: integrations.length, limit: limits.integrations },
      eventsThisMonth: { used: eventsThisMonth, limit: limits.eventsPerMonth },
      simulationsThisMonth: { used: simulationsThisMonth, limit: limits.simulationsPerMonth },
      periodStart: start,
      periodEnd: end,
    };
  }

  async can(organizationId: string, feature: EntitlementFeature): Promise<boolean> {
    const { limits } = await this.resolve(organizationId);
    return limits[feature];
  }

  async assertFeature(organizationId: string, feature: EntitlementFeature): Promise<void> {
    const { limits, plan } = await this.resolve(organizationId);
    if (!limits[feature]) {
      throw AppError.entitlementRequired(feature, plan);
    }
  }

  /**
   * Spends one ingest unit against the plan's per-minute and per-month budgets.
   *
   * The process env ceiling still applies: a replica farm must be able to shed
   * load below what enterprise would otherwise allow. The effective per-minute
   * limit is `min(env, plan)`.
   */
  async consumeIngest(organizationId: string): Promise<void> {
    const { limits, plan } = await this.resolve(organizationId);
    const ceiling = this.config.get("INGEST_RATE_LIMIT_PER_MINUTE");
    const perMinute = Math.min(ceiling, limits.eventsPerMinute);

    let minute;
    try {
      minute = await this.limiter.hit(`ingest:${organizationId}`, perMinute, MINUTE_MS);
    } catch {
      throw AppError.dependencyUnavailable("Rate limiter is unavailable.");
    }
    if (!minute.allowed) throw AppError.rateLimited(minute.retryAfterSeconds);

    if (limits.eventsPerMonth === null) return;

    const monthKey = utcMonthKey(this.clock.now());
    let month;
    try {
      month = await this.limiter.hit(
        `ingest-month:${organizationId}:${monthKey}`,
        limits.eventsPerMonth,
        MONTH_WINDOW_MS,
      );
    } catch {
      throw AppError.dependencyUnavailable("Rate limiter is unavailable.");
    }
    if (!month.allowed) {
      throw AppError.entitlementLimitReached({
        resource: "events",
        limit: limits.eventsPerMonth,
        current: limits.eventsPerMonth,
        plan,
      });
    }
  }

  async assertSeatAvailable(organizationId: string): Promise<void> {
    const { limits, plan } = await this.resolve(organizationId);
    if (limits.members === null) return;

    const members = await this.users.listOrganizationMembers(organizationId);
    if (members.length >= limits.members) {
      throw AppError.entitlementLimitReached({
        resource: "users",
        limit: limits.members,
        current: members.length,
        plan,
      });
    }
  }

  async assertIntegrationSlot(organizationId: string): Promise<void> {
    const { limits, plan } = await this.resolve(organizationId);
    if (limits.integrations === null) return;

    const existing = await this.integrations.list(organizationId);
    if (existing.length >= limits.integrations) {
      throw AppError.entitlementLimitReached({
        resource: "integrations",
        limit: limits.integrations,
        current: existing.length,
        plan,
      });
    }
  }

  async assertProcessSlot(organizationId: string): Promise<void> {
    const { limits, plan } = await this.resolve(organizationId);
    if (limits.processes === null) return;

    const existing = await this.processes.list(organizationId, { includeArchived: false });
    if (existing.length >= limits.processes) {
      throw AppError.entitlementLimitReached({
        resource: "processes",
        limit: limits.processes,
        current: existing.length,
        plan,
      });
    }
  }

  async assertSimulationAvailable(organizationId: string): Promise<void> {
    const { limits, plan } = await this.resolve(organizationId);
    if (limits.simulationsPerMonth === null) return;

    const { start, end } = utcMonthBounds(this.clock.now());
    const used = await this.simulations.countCreatedBetween(organizationId, start, end);
    if (used >= limits.simulationsPerMonth) {
      throw AppError.entitlementLimitReached({
        resource: "simulations",
        limit: limits.simulationsPerMonth,
        current: used,
        plan,
      });
    }
  }

  async clampRetentionDays(
    organizationId: string,
    kind: "event" | "signal",
    days: number,
  ): Promise<number> {
    const { limits } = await this.resolve(organizationId);
    const cap = kind === "event" ? limits.eventRetentionDays : limits.signalRetentionDays;
    if (days > cap) {
      throw AppError.validation(
        `Retention exceeds this plan's ${cap}-day cap`,
        `This plan allows at most ${cap} days of ${kind} history.`,
      );
    }
    return days;
  }

  async effectiveRetention(
    organizationId: string,
    stored: { eventRetentionDays: number; signalRetentionDays: number },
  ): Promise<{ eventRetentionDays: number; signalRetentionDays: number }> {
    const { limits } = await this.resolve(organizationId);
    return {
      eventRetentionDays: Math.min(stored.eventRetentionDays, limits.eventRetentionDays),
      signalRetentionDays: Math.min(stored.signalRetentionDays, limits.signalRetentionDays),
    };
  }

  async resolve(
    organizationId: string,
  ): Promise<{
    plan: Plan;
    effectivePlan: Plan;
    status: SubscriptionStatus;
    writeAccess: boolean;
    limits: PlanLimits;
    subscription: SubscriptionRecord | null;
  }> {
    const [organization, subscription, overrideRows] = await Promise.all([
      this.accounts.findOrganizationById(organizationId),
      this.billing.findSubscription(organizationId),
      this.billing.listOverrides(organizationId),
    ]);

    const plan = subscription?.plan ?? organization?.plan ?? "free";
    const status = subscription?.status ?? "active";
    const provider = subscription?.billingProvider ?? "none";

    const writeAccess =
      provider === "stripe" ? WRITE_ACCESS_STATUSES.has(status) : true;
    const effectivePlan = writeAccess ? plan : "free";
    const catalogue = limitsFor(effectivePlan);
    const overrides = overrideRows.map((row) => ({
      key: row.key as EntitlementKey,
      numberValue: row.numberValue,
      boolValue: row.boolValue,
    }));
    // Overrides always apply — an Enterprise contract can raise a Free-fallback
    // org that is waiting on a paper renewal, without inventing a new plan.
    const limits = applyOverrides(catalogue, overrides);

    return { plan, effectivePlan, status, writeAccess, limits, subscription };
  }
}

/** Inclusive start and exclusive end of the UTC calendar month containing `now`. */
export function utcMonthBounds(now: number): { start: number; end: number } {
  const date = new Date(now);
  const start = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
  const end = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
  return { start, end };
}

function utcMonthKey(now: number): string {
  const date = new Date(now);
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${date.getUTCFullYear()}-${month}`;
}
