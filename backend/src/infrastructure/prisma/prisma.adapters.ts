import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";

import { PrismaService } from "./prisma.service";
import { clampLimit, decodeCursor, encodeCursor } from "../pagination";
import type { Plan } from "../../domain/accounts/account";
import type { Baseline, BaselineMetric } from "../../domain/detection/baseline";
import type {
  CanonicalEvent,
  EventOutcome,
  EventSeverity,
  ProcessingStatus,
} from "../../domain/events/canonical-event";
import type {
  Signal,
  SignalCategory,
  SignalFilters,
  SignalState,
} from "../../domain/signals/signal";
import type { CurrencyCode, Severity } from "../../domain/shared/vocabulary";
import type {
  AccountCreation,
  AccountDraft,
  AccountRepository,
  ApiKeyRecord,
  ApiKeyRepository,
  AuditEntry,
  AuditLog,
  MembershipRecord,
  ProcessConfigRecord,
  ProcessConfigRepository,
  SessionRecord,
  SessionRepository,
  UserRecord,
  UserRepository,
  BaselineStore,
  ConditionRecord,
  ConditionStore,
  EventPage,
  EventQuery,
  EventRepository,
  EventWriteResult,
  SignalRepository,
} from "../../ports";

/**
 * PostgreSQL adapters.
 *
 * The mapping between the domain vocabulary (lower-case, hyphenated) and the
 * database enums (upper-case, underscored) is confined to this file. Everything
 * above it speaks domain terms only, so a schema rename never propagates into
 * business logic.
 *
 * Timestamps cross this boundary as BigInt and are converted to `number`. Epoch
 * milliseconds stay exactly representable as a double until the year 287396, so
 * the narrowing is safe and keeps one numeric type in the domain.
 */

// ── enum mapping ────────────────────────────────────────────────────────────

const PLAN_TO_DB = {
  trial: "TRIAL",
  business: "BUSINESS",
  enterprise: "ENTERPRISE",
} as const satisfies Record<Plan, string>;

const OUTCOME_TO_DB = {
  success: "SUCCESS",
  failure: "FAILURE",
  retry: "RETRY",
  timeout: "TIMEOUT",
  degraded: "DEGRADED",
} as const satisfies Record<EventOutcome, string>;

const OUTCOME_FROM_DB: Record<string, EventOutcome> = invert(OUTCOME_TO_DB);

const EVENT_SEVERITY_TO_DB = {
  info: "INFO",
  notice: "NOTICE",
  warning: "WARNING",
  error: "ERROR",
} as const satisfies Record<EventSeverity, string>;

const EVENT_SEVERITY_FROM_DB: Record<string, EventSeverity> = invert(EVENT_SEVERITY_TO_DB);

const PROCESSING_TO_DB = {
  pending: "PENDING",
  processing: "PROCESSING",
  processed: "PROCESSED",
  failed: "FAILED",
  duplicate: "DUPLICATE",
} as const satisfies Record<ProcessingStatus, string>;

const PROCESSING_FROM_DB: Record<string, ProcessingStatus> = invert(PROCESSING_TO_DB);

const SIGNAL_SEVERITY_TO_DB = {
  low: "LOW",
  medium: "MEDIUM",
  high: "HIGH",
  critical: "CRITICAL",
} as const satisfies Record<Severity, string>;

const SIGNAL_SEVERITY_FROM_DB: Record<string, Severity> = invert(SIGNAL_SEVERITY_TO_DB);

const SIGNAL_STATE_TO_DB = {
  active: "ACTIVE",
  acknowledged: "ACKNOWLEDGED",
  resolved: "RESOLVED",
  muted: "MUTED",
} as const satisfies Record<SignalState, string>;

const SIGNAL_STATE_FROM_DB: Record<string, SignalState> = invert(SIGNAL_STATE_TO_DB);

const CATEGORY_TO_DB = {
  anomaly: "ANOMALY",
  latency: "LATENCY",
  "failure-risk": "FAILURE_RISK",
  capacity: "CAPACITY",
  dependency: "DEPENDENCY",
  sla: "SLA",
  "behavior-change": "BEHAVIOR_CHANGE",
} as const satisfies Record<SignalCategory, string>;

const CATEGORY_FROM_DB: Record<string, SignalCategory> = invert(CATEGORY_TO_DB);

const BASELINE_METRIC_TO_DB = {
  "error-rate": "ERROR_RATE",
  "latency-p95": "LATENCY_P95",
  throughput: "THROUGHPUT",
} as const satisfies Record<BaselineMetric, string>;

const BASELINE_METRIC_FROM_DB: Record<string, BaselineMetric> = invert(BASELINE_METRIC_TO_DB);

function invert<K extends string, V extends string>(source: Record<K, V>): Record<V, K> {
  const result = {} as Record<V, K>;
  for (const [key, value] of Object.entries(source) as Array<[K, V]>) result[value] = key;
  return result;
}

// ── events ──────────────────────────────────────────────────────────────────

@Injectable()
export class PrismaEventRepository implements EventRepository {
  constructor(private readonly prisma: PrismaService) {}

  async insertIfAbsent(event: CanonicalEvent): Promise<EventWriteResult> {
    try {
      const created = await this.prisma.event.create({ data: toEventRow(event) });
      return { event: fromEventRow(created), created: true };
    } catch (error) {
      // P2002 is the unique violation on (organizationId, idempotencyKey) — the
      // duplicate delivery case. Letting the database decide is what makes this
      // safe under concurrent redelivery; a read-then-write would race.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        const existing = await this.prisma.event.findUnique({
          where: {
            organizationId_idempotencyKey: {
              organizationId: event.organizationId,
              idempotencyKey: event.idempotencyKey,
            },
          },
        });
        if (existing) return { event: fromEventRow(existing), created: false };
      }
      throw error;
    }
  }

  async findById(organizationId: string, id: string): Promise<CanonicalEvent | null> {
    const row = await this.prisma.event.findFirst({ where: { id, organizationId } });
    return row ? fromEventRow(row) : null;
  }

  async findInWindow(
    organizationId: string,
    from: number,
    to: number,
    processId?: string | null,
  ): Promise<CanonicalEvent[]> {
    const rows = await this.prisma.event.findMany({
      where: {
        organizationId,
        timestamp: { gte: BigInt(Math.trunc(from)), lte: BigInt(Math.trunc(to)) },
        ...(processId !== undefined && processId !== null ? { processId } : {}),
      },
      orderBy: { timestamp: "asc" },
      // A window is bounded work: a pathological burst must not pull an
      // unbounded result set into memory during detection.
      take: 10_000,
    });
    return rows.map(fromEventRow);
  }

  async list(query: EventQuery): Promise<EventPage> {
    const limit = clampLimit(query.limit);
    const cursor = query.cursor ? decodeCursor(query.cursor) : null;

    const rows = await this.prisma.event.findMany({
      where: {
        organizationId: query.organizationId,
        ...(query.from !== undefined || query.to !== undefined
          ? {
              timestamp: {
                ...(query.from !== undefined ? { gte: BigInt(Math.trunc(query.from)) } : {}),
                ...(query.to !== undefined ? { lte: BigInt(Math.trunc(query.to)) } : {}),
              },
            }
          : {}),
        ...(query.processId !== undefined ? { processId: query.processId } : {}),
        ...(query.sources?.length ? { source: { in: query.sources } } : {}),
        // Keyset predicate: strictly older, or same instant with a lower id.
        ...(cursor
          ? {
              OR: [
                { timestamp: { lt: BigInt(cursor.timestamp) } },
                { timestamp: BigInt(cursor.timestamp), id: { lt: cursor.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ timestamp: "desc" }, { id: "desc" }],
      // One extra row answers "is there another page?" without a second count
      // query over a table that is large by design.
      take: limit + 1,
    });

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];

    return {
      items: page.map(fromEventRow),
      hasMore,
      nextCursor:
        hasMore && last ? encodeCursor({ timestamp: Number(last.timestamp), id: last.id }) : null,
    };
  }

  async markProcessingStatus(
    organizationId: string,
    id: string,
    status: ProcessingStatus,
    error?: string,
  ): Promise<void> {
    await this.prisma.event.updateMany({
      where: { id, organizationId },
      data: {
        processingStatus: PROCESSING_TO_DB[status] as never,
        processingError: error ?? null,
      },
    });
  }

  async countByOrganization(organizationId: string): Promise<number> {
    return this.prisma.event.count({ where: { organizationId } });
  }
}

type EventRow = Prisma.EventGetPayload<Record<string, never>>;

function toEventRow(event: CanonicalEvent): Prisma.EventUncheckedCreateInput {
  return {
    id: event.id,
    organizationId: event.organizationId,
    source: event.source,
    sourceEventId: event.sourceEventId,
    eventType: event.eventType,
    entityType: event.entityType,
    entityId: event.entityId,
    correlationId: event.correlationId,
    processId: event.processId,
    timestamp: BigInt(Math.trunc(event.timestamp)),
    receivedAt: BigInt(Math.trunc(event.receivedAt)),
    outcome: OUTCOME_TO_DB[event.outcome] as never,
    severity: EVENT_SEVERITY_TO_DB[event.severity] as never,
    durationMs: event.durationMs === null ? null : Math.trunc(event.durationMs),
    message: event.message,
    payload: event.payload as Prisma.InputJsonValue,
    metadata: event.metadata as Prisma.InputJsonValue,
    schemaVersion: event.schemaVersion,
    processingStatus: PROCESSING_TO_DB[event.processingStatus] as never,
    idempotencyKey: event.idempotencyKey,
  };
}

function fromEventRow(row: EventRow): CanonicalEvent {
  return {
    id: row.id,
    organizationId: row.organizationId,
    source: row.source,
    sourceEventId: row.sourceEventId,
    eventType: row.eventType,
    entityType: row.entityType,
    entityId: row.entityId,
    correlationId: row.correlationId,
    processId: row.processId,
    timestamp: Number(row.timestamp),
    receivedAt: Number(row.receivedAt),
    outcome: OUTCOME_FROM_DB[row.outcome] ?? "success",
    severity: EVENT_SEVERITY_FROM_DB[row.severity] ?? "info",
    durationMs: row.durationMs,
    message: row.message,
    payload: (row.payload ?? {}) as Record<string, unknown>,
    metadata: (row.metadata ?? {}) as Record<string, unknown>,
    schemaVersion: row.schemaVersion,
    processingStatus: PROCESSING_FROM_DB[row.processingStatus] ?? "pending",
    idempotencyKey: row.idempotencyKey,
  };
}

// ── signals ─────────────────────────────────────────────────────────────────

@Injectable()
export class PrismaSignalRepository implements SignalRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Writes a signal and replaces its evidence.
   *
   * Evidence is deleted and re-inserted rather than diffed: it is a snapshot of
   * the measurements as of the latest evaluation, so "merging" older evidence
   * into a newer conclusion would produce a signal whose numbers never coexisted.
   * The whole operation is one transaction so a signal is never visible with
   * evidence half-replaced.
   */
  async upsertByFingerprint(signal: Signal): Promise<Signal> {
    const existing = await this.prisma.signal.findFirst({
      where: {
        organizationId: signal.organizationId,
        fingerprint: signal.fingerprint,
        state: { not: "RESOLVED" as never },
      },
      select: { id: true },
    });

    const id = existing?.id ?? signal.id;
    const row = toSignalRow({ ...signal, id });

    await this.prisma.$transaction(async (tx) => {
      await tx.signal.upsert({ where: { id }, create: row, update: row });

      await tx.signalEvidence.deleteMany({ where: { signalId: id } });
      await tx.signalHypothesis.deleteMany({ where: { signalId: id } });

      if (signal.evidence.length > 0) {
        await tx.signalEvidence.createMany({
          data: signal.evidence.map((item) => ({
            id: item.id,
            signalId: id,
            statement: item.statement,
            measurement: item.measurement,
            metric: item.metric,
            value: item.value,
            baseline: item.baseline,
            deviation: item.deviation,
            source: item.source,
            observedAt: BigInt(Math.trunc(item.observedAt)),
          })),
        });
      }

      if (signal.hypotheses.length > 0) {
        await tx.signalHypothesis.createMany({
          data: signal.hypotheses.map((item) => ({
            id: item.id,
            signalId: id,
            statement: item.statement,
            likelihood: item.likelihood,
            supportingEvidenceIds: item.supportingEvidenceIds,
            contradictingEvidenceIds: item.contradictingEvidenceIds,
            verificationStep: item.verificationStep,
          })),
        });
      }
    });

    return { ...signal, id };
  }

  async findById(organizationId: string, id: string): Promise<Signal | null> {
    const row = await this.prisma.signal.findFirst({
      where: { id, organizationId },
      include: { evidence: true, hypotheses: true },
    });
    return row ? fromSignalRow(row) : null;
  }

  async findOpenByScope(organizationId: string, scopeKey: string): Promise<Signal[]> {
    const rows = await this.prisma.signal.findMany({
      where: { organizationId, scopeKey, state: { not: "RESOLVED" as never } },
      include: { evidence: true, hypotheses: true },
    });
    return rows.map(fromSignalRow);
  }

  async list(organizationId: string, filters: SignalFilters, limit: number): Promise<Signal[]> {
    const rows = await this.prisma.signal.findMany({
      where: {
        organizationId,
        ...(filters.categories?.length
          ? { category: { in: filters.categories.map((c) => CATEGORY_TO_DB[c]) as never } }
          : {}),
        ...(filters.severities?.length
          ? { severity: { in: filters.severities.map((s) => SIGNAL_SEVERITY_TO_DB[s]) as never } }
          : {}),
        ...(filters.states?.length
          ? { state: { in: filters.states.map((s) => SIGNAL_STATE_TO_DB[s]) as never } }
          : {}),
        ...(filters.processIds?.length ? { processId: { in: filters.processIds } } : {}),
        ...(filters.minConfidence !== undefined
          ? { confidence: { gte: filters.minConfidence } }
          : {}),
        ...(filters.search
          ? {
              OR: [
                { title: { contains: filters.search, mode: "insensitive" as const } },
                { summary: { contains: filters.search, mode: "insensitive" as const } },
                { processName: { contains: filters.search, mode: "insensitive" as const } },
              ],
            }
          : {}),
      },
      include: { evidence: true, hypotheses: true },
      // Matches the console's reading order and the composite index backing it.
      orderBy: [{ severity: "desc" }, { detectedAt: "desc" }],
      take: clampLimit(limit),
    });

    return rows.map(fromSignalRow);
  }

  async countRecurrence(
    organizationId: string,
    fingerprint: string,
    since: number,
  ): Promise<number> {
    return this.prisma.signal.count({
      where: { organizationId, fingerprint, detectedAt: { gte: BigInt(Math.trunc(since)) } },
    });
  }
}

type SignalRowWithRelations = Prisma.SignalGetPayload<{
  include: { evidence: true; hypotheses: true };
}>;

function toSignalRow(signal: Signal): Prisma.SignalUncheckedCreateInput {
  return {
    id: signal.id,
    organizationId: signal.organizationId,
    fingerprint: signal.fingerprint,
    scopeKey: scopeKeyOf(signal),
    processId: signal.processId,
    processName: signal.processName,
    title: signal.title,
    summary: signal.summary,
    category: CATEGORY_TO_DB[signal.category] as never,
    severity: SIGNAL_SEVERITY_TO_DB[signal.severity] as never,
    state: SIGNAL_STATE_TO_DB[signal.state] as never,
    confidence: signal.confidence,
    detector: signal.detector,
    detectedAt: BigInt(Math.trunc(signal.detectedAt)),
    lastSeenAt: BigInt(Math.trunc(signal.lastSeenAt)),
    durationMinutes: Math.trunc(signal.durationMinutes),
    impactStatement: signal.impactStatement,
    potentialImpactAmount: new Prisma.Decimal(signal.potentialImpact.amount),
    potentialImpactCurrency: signal.potentialImpact.currency,
    riskScore: signal.risk.finalScore,
    riskComponents: signal.risk as unknown as Prisma.InputJsonValue,
    recurrence: signal.recurrence,
    acknowledgedBy: signal.acknowledgedBy ?? null,
    relatedEventIds: signal.relatedEventIds,
  };
}

function fromSignalRow(row: SignalRowWithRelations): Signal {
  const signal: Signal = {
    id: row.id,
    organizationId: row.organizationId,
    title: row.title,
    category: CATEGORY_FROM_DB[row.category] ?? "anomaly",
    severity: SIGNAL_SEVERITY_FROM_DB[row.severity] ?? "low",
    state: SIGNAL_STATE_FROM_DB[row.state] ?? "active",
    confidence: row.confidence,
    detectedAt: Number(row.detectedAt),
    lastSeenAt: Number(row.lastSeenAt),
    durationMinutes: row.durationMinutes,
    processId: row.processId,
    processName: row.processName,
    summary: row.summary,
    evidence: row.evidence.map((item) => ({
      id: item.id,
      statement: item.statement,
      measurement: item.measurement,
      observedAt: Number(item.observedAt),
      source: item.source,
      metric: item.metric,
      value: item.value,
      baseline: item.baseline,
      deviation: item.deviation,
    })),
    hypotheses: row.hypotheses.map((item) => ({
      id: item.id,
      statement: item.statement,
      likelihood: item.likelihood,
      supportingEvidenceIds: item.supportingEvidenceIds,
      contradictingEvidenceIds: item.contradictingEvidenceIds,
      verificationStep: item.verificationStep,
    })),
    potentialImpact: {
      amount: Number(row.potentialImpactAmount),
      currency: row.potentialImpactCurrency as "EUR" | "USD" | "GBP",
    },
    impactStatement: row.impactStatement,
    affectedDependencies: [],
    relatedEventIds: row.relatedEventIds,
    relatedSignalIds: [],
    recommendationIds: [],
    detector: row.detector,
    recurrence: row.recurrence,
    acknowledgedBy: row.acknowledgedBy ?? undefined,
    // Stored whole as JSON so the score stays decomposable after a weight change.
    risk: row.riskComponents as unknown as Signal["risk"],
    fingerprint: row.fingerprint,
  };

  return signal;
}

/** Fingerprints are `<detector>:<scopeKey>`; the scope is everything after the first colon. */
function scopeKeyOf(signal: Signal): string {
  const separator = signal.fingerprint.indexOf(":");
  return separator >= 0 ? signal.fingerprint.slice(separator + 1) : signal.fingerprint;
}

// ── baselines, conditions, credentials ──────────────────────────────────────

@Injectable()
export class PrismaBaselineStore implements BaselineStore {
  constructor(private readonly prisma: PrismaService) {}

  async load(organizationId: string, scopeKey: string): Promise<Map<BaselineMetric, Baseline>> {
    const rows = await this.prisma.baseline.findMany({ where: { organizationId, scopeKey } });

    return new Map(
      rows.map((row) => {
        const metric = BASELINE_METRIC_FROM_DB[row.metric] ?? "error-rate";
        return [
          metric,
          {
            organizationId: row.organizationId,
            scopeKey: row.scopeKey,
            metric,
            state: { mean: row.mean, variance: row.variance, count: row.observations },
            updatedAt: Number(row.updatedAt),
          } satisfies Baseline,
        ];
      }),
    );
  }

  async save(baselines: readonly Baseline[]): Promise<void> {
    // Sequential upserts inside one transaction: the set is at most three rows
    // per scope, so batching complexity would buy nothing.
    await this.prisma.$transaction(
      baselines.map((baseline) => {
        const key = {
          organizationId: baseline.organizationId,
          scopeKey: baseline.scopeKey,
          metric: BASELINE_METRIC_TO_DB[baseline.metric] as never,
        };
        const values = {
          mean: baseline.state.mean,
          variance: baseline.state.variance,
          observations: baseline.state.count,
          updatedAt: BigInt(Math.trunc(baseline.updatedAt)),
        };
        return this.prisma.baseline.upsert({
          where: { organizationId_scopeKey_metric: key },
          create: { ...key, ...values },
          update: values,
        });
      }),
    );
  }
}

@Injectable()
export class PrismaConditionStore implements ConditionStore {
  constructor(private readonly prisma: PrismaService) {}

  async load(
    organizationId: string,
    fingerprints: readonly string[],
  ): Promise<Map<string, ConditionRecord>> {
    if (fingerprints.length === 0) return new Map();

    const rows = await this.prisma.detectedCondition.findMany({
      where: { organizationId, fingerprint: { in: [...fingerprints] } },
    });

    return new Map(
      rows.map((row) => [
        row.fingerprint,
        {
          organizationId: row.organizationId,
          fingerprint: row.fingerprint,
          consecutiveHits: row.consecutiveHits,
          firstSeenAt: Number(row.firstSeenAt),
          lastSeenAt: Number(row.lastSeenAt),
        } satisfies ConditionRecord,
      ]),
    );
  }

  async save(records: readonly ConditionRecord[]): Promise<void> {
    if (records.length === 0) return;

    await this.prisma.$transaction(
      records.map((record) => {
        const values = {
          consecutiveHits: record.consecutiveHits,
          firstSeenAt: BigInt(Math.trunc(record.firstSeenAt)),
          lastSeenAt: BigInt(Math.trunc(record.lastSeenAt)),
        };
        return this.prisma.detectedCondition.upsert({
          where: {
            organizationId_fingerprint: {
              organizationId: record.organizationId,
              fingerprint: record.fingerprint,
            },
          },
          create: {
            organizationId: record.organizationId,
            fingerprint: record.fingerprint,
            ...values,
          },
          update: values,
        });
      }),
    );
  }

  async clear(organizationId: string, fingerprints: readonly string[]): Promise<void> {
    if (fingerprints.length === 0) return;
    await this.prisma.detectedCondition.deleteMany({
      where: { organizationId, fingerprint: { in: [...fingerprints] } },
    });
  }
}

@Injectable()
export class PrismaApiKeyRepository implements ApiKeyRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findByPrefix(prefix: string): Promise<ApiKeyRecord | null> {
    const row = await this.prisma.apiKey.findUnique({ where: { prefix } });
    if (!row) return null;

    return {
      id: row.id,
      organizationId: row.organizationId,
      name: row.name,
      prefix: row.prefix,
      hash: row.hash,
      scopes: row.scopes,
      createdAt: row.createdAt.getTime(),
      lastUsedAt: row.lastUsedAt?.getTime() ?? null,
      expiresAt: row.expiresAt?.getTime() ?? null,
      revokedAt: row.revokedAt?.getTime() ?? null,
      webhookSecret: row.webhookSecret,
    };
  }

  async touchLastUsed(id: string, at: number): Promise<void> {
    await this.prisma.apiKey.update({
      where: { id },
      data: { lastUsedAt: new Date(at) },
    });
  }
}

@Injectable()
export class PrismaAccountRepository implements AccountRepository {
  constructor(private readonly prisma: PrismaService) {}

  async createAccount(draft: AccountDraft): Promise<AccountCreation> {
    const { organization, apiKey } = draft;

    try {
      // One transaction, because an organization without its first key is a
      // tenant nobody can reach and a key without its organization is a
      // credential that authenticates into nothing. Neither half is a state
      // worth being able to observe.
      await this.prisma.$transaction([
        this.prisma.organization.create({
          data: {
            id: organization.id,
            name: organization.name,
            slug: organization.slug,
            plan: PLAN_TO_DB[organization.plan],
            region: organization.region,
            // Written explicitly rather than left to the column default so the
            // organization and its key share one instant, and so the value
            // returned to the caller is the value that was stored.
            createdAt: new Date(organization.createdAt),
          },
        }),
        this.prisma.apiKey.create({
          data: {
            id: apiKey.id,
            organizationId: apiKey.organizationId,
            name: apiKey.name,
            prefix: apiKey.prefix,
            hash: apiKey.hash,
            scopes: apiKey.scopes,
            webhookSecret: apiKey.webhookSecret,
            createdAt: new Date(apiKey.createdAt),
          },
        }),
      ]);
    } catch (error) {
      // Only a slug collision is an expected outcome. A prefix collision is 48
      // bits of randomness landing twice and means something is wrong with the
      // generator, so it propagates as a 500 rather than being reported to the
      // caller as "that name is taken".
      if (isUniqueViolationOn(error, "slug")) return { created: false, conflict: "slug" };
      throw error;
    }

    return { created: true, organization };
  }
}

function isUniqueViolationOn(error: unknown, column: string): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") {
    return false;
  }

  const target = error.meta?.["target"];
  if (Array.isArray(target)) return target.includes(column);
  // Some drivers report the constraint name instead of the column list.
  return typeof target === "string" && target.includes(column);
}

@Injectable()
export class PrismaProcessConfigRepository implements ProcessConfigRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findByScopeKey(organizationId: string, scopeKey: string): Promise<ProcessConfigRecord | null> {
    const row = await this.prisma.processConfig.findUnique({
      where: { organizationId_scopeKey: { organizationId, scopeKey } },
    });
    if (!row) return null;
    return {
      organizationId: row.organizationId,
      scopeKey: row.scopeKey,
      displayName: row.displayName,
      businessImpact: row.businessImpact,
      slaTargetMs: row.slaTargetMs !== null ? Number(row.slaTargetMs) : null,
      costPerFailure: row.costPerFailure !== null ? Number(row.costPerFailure) : null,
      currency: row.currency as CurrencyCode,
    };
  }
}

@Injectable()
export class PrismaUserRepository implements UserRepository {
  constructor(private readonly prisma: PrismaService) {}

  async create(record: UserRecord): Promise<void> {
    await this.prisma.user.create({
      data: {
        id: record.id,
        email: record.email,
        name: record.name,
        passwordHash: record.passwordHash,
        status: record.status.toUpperCase() as never,
        mfaEnabled: record.mfaEnabled,
        avatarTone: record.avatarTone,
        lastActiveAt: record.lastActiveAt !== null ? new Date(record.lastActiveAt) : null,
        createdAt: new Date(record.createdAt),
      },
    });
  }

  async findByEmail(email: string): Promise<UserRecord | null> {
    const row = await this.prisma.user.findUnique({ where: { email } });
    return row ? fromUserRow(row) : null;
  }

  async findById(id: string): Promise<UserRecord | null> {
    const row = await this.prisma.user.findUnique({ where: { id } });
    return row ? fromUserRow(row) : null;
  }

  async updatePasswordHash(id: string, hash: string): Promise<void> {
    await this.prisma.user.update({ where: { id }, data: { passwordHash: hash } });
  }

  async touchLastActive(id: string, at: number): Promise<void> {
    await this.prisma.user.update({ where: { id }, data: { lastActiveAt: new Date(at) } });
  }

  async upsertMembership(record: MembershipRecord): Promise<void> {
    await this.prisma.membership.upsert({
      where: { id: record.id },
      create: {
        id: record.id,
        organizationId: record.organizationId,
        userId: record.userId,
        role: record.role.toUpperCase() as never,
        team: record.team,
        status: record.status.toUpperCase() as never,
        joinedAt: new Date(record.joinedAt),
        revokedAt: record.revokedAt !== null ? new Date(record.revokedAt) : null,
      },
      update: {
        role: record.role.toUpperCase() as never,
        team: record.team,
        status: record.status.toUpperCase() as never,
        revokedAt: record.revokedAt !== null ? new Date(record.revokedAt) : null,
      },
    });
  }

  async findMembership(userId: string, organizationId: string): Promise<MembershipRecord | null> {
    const row = await this.prisma.membership.findFirst({ where: { userId, organizationId } });
    return row ? fromMembershipRow(row) : null;
  }

  async listMemberships(userId: string): Promise<MembershipRecord[]> {
    const rows = await this.prisma.membership.findMany({ where: { userId } });
    return rows.map(fromMembershipRow);
  }
}

@Injectable()
export class PrismaSessionRepository implements SessionRepository {
  constructor(private readonly prisma: PrismaService) {}

  async create(record: SessionRecord): Promise<void> {
    await this.prisma.session.create({
      data: {
        id: record.id,
        userId: record.userId,
        organizationId: record.organizationId,
        refreshTokenHash: record.refreshTokenHash,
        ip: record.ip,
        userAgent: record.userAgent,
        createdAt: new Date(record.createdAt),
        lastUsedAt: new Date(record.lastUsedAt),
        expiresAt: new Date(record.expiresAt),
        revokedAt: record.revokedAt !== null ? new Date(record.revokedAt) : null,
        rotatedToId: record.rotatedToId,
      },
    });
  }

  async findById(id: string): Promise<SessionRecord | null> {
    const row = await this.prisma.session.findUnique({ where: { id } });
    return row ? fromSessionRow(row) : null;
  }

  async findByRefreshHash(hash: string): Promise<SessionRecord | null> {
    const row = await this.prisma.session.findFirst({ where: { refreshTokenHash: hash } });
    return row ? fromSessionRow(row) : null;
  }

  async revoke(id: string, at: number): Promise<void> {
    await this.prisma.session.update({ where: { id }, data: { revokedAt: new Date(at) } });
  }

  async revokeAllForUser(userId: string, at: number): Promise<void> {
    await this.prisma.session.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date(at) },
    });
  }

  async markRotated(id: string, nextId: string, at: number): Promise<void> {
    await this.prisma.session.update({
      where: { id },
      data: { rotatedToId: nextId, lastUsedAt: new Date(at) },
    });
  }
}

@Injectable()
export class PrismaAuditLog implements AuditLog {
  constructor(private readonly prisma: PrismaService) {}

  async record(entry: AuditEntry): Promise<void> {
    await this.prisma.auditLog.create({
      data: {
        id: entry.id,
        organizationId: entry.organizationId,
        actorUserId: entry.actorUserId,
        actorApiKeyId: entry.actorApiKeyId,
        actorEmail: entry.actorEmail,
        actorName: entry.actorName,
        action: entry.action,
        resourceType: entry.resourceType,
        resourceId: entry.resourceId,
        status: entry.status.toUpperCase() as never,
        ip: entry.ip,
        userAgent: entry.userAgent,
        requestId: entry.requestId,
        metadata: entry.metadata,
        occurredAt: BigInt(Math.trunc(entry.occurredAt)),
      },
    });
  }
}

function fromUserRow(row: {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
  status: string;
  mfaEnabled: boolean;
  avatarTone: number;
  lastActiveAt: Date | null;
  createdAt: Date;
}): UserRecord {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    passwordHash: row.passwordHash,
    status: row.status.toLowerCase() as UserRecord["status"],
    mfaEnabled: row.mfaEnabled,
    avatarTone: row.avatarTone,
    lastActiveAt: row.lastActiveAt?.getTime() ?? null,
    createdAt: row.createdAt.getTime(),
  };
}

function fromMembershipRow(row: {
  id: string;
  organizationId: string;
  userId: string;
  role: string;
  team: string | null;
  status: string;
  joinedAt: Date | null;
  revokedAt: Date | null;
}): MembershipRecord {
  return {
    id: row.id,
    organizationId: row.organizationId,
    userId: row.userId,
    role: row.role.toLowerCase() as MembershipRecord["role"],
    team: row.team,
    status: row.status.toLowerCase() as MembershipRecord["status"],
    joinedAt: row.joinedAt?.getTime() ?? 0,
    revokedAt: row.revokedAt?.getTime() ?? null,
  };
}

function fromSessionRow(row: {
  id: string;
  userId: string;
  organizationId: string;
  refreshTokenHash: string;
  ip: string | null;
  userAgent: string | null;
  createdAt: Date;
  lastUsedAt: Date;
  expiresAt: Date;
  revokedAt: Date | null;
  rotatedToId: string | null;
}): SessionRecord {
  return {
    id: row.id,
    userId: row.userId,
    organizationId: row.organizationId,
    refreshTokenHash: row.refreshTokenHash,
    ip: row.ip,
    userAgent: row.userAgent,
    createdAt: row.createdAt.getTime(),
    lastUsedAt: row.lastUsedAt.getTime(),
    expiresAt: row.expiresAt.getTime(),
    revokedAt: row.revokedAt?.getTime() ?? null,
    rotatedToId: row.rotatedToId,
  };
}
