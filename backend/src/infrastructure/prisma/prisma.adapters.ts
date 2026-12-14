import { randomBytes } from "node:crypto";
import { Inject, Injectable, Logger } from "@nestjs/common";
import { Prisma } from "@prisma/client";

import { runWithOrganizationRls, runWithRls } from "./rls-context";
import { PrismaService } from "./prisma.service";
import { clampLimit, decodeCursor, encodeCursor } from "../pagination";
import type { Organization, Plan } from "../../domain/accounts/account";
import type { Baseline, BaselineMetric } from "../../domain/detection/baseline";
import type { ActorType, DetectionRuleHit } from "../../domain/events/actor";
import { asRecord } from "../../domain/events/payload";
import type {
  CanonicalEvent,
  EventOutcome,
  EventSeverity,
  ProcessingStatus,
} from "../../domain/events/canonical-event";
import type { AiChangeRecord, FollowUpFix } from "../../domain/ai-changes/ai-change";
import { scopeKeyFor } from "../../domain/processes/correlation";
import type {
  Signal,
  SignalCategory,
  SignalFilters,
  SignalState,
} from "../../domain/signals/signal";
import type { CurrencyCode, Severity } from "../../domain/shared/vocabulary";
import { DETECTION_WINDOW_EVENT_LIMIT, ENCRYPTOR } from "../../ports";
import type {
  AccountCreation,
  AccountDraft,
  AccountRepository,
  AccountStatus,
  ApiKeyRecord,
  DeliveryStatsBySource,
  ProvisionedProcess,
  DeliverableWebhook,
  NewWebhook,
  WebhookFormat,
  ApiKeyRepository,
  AuditEntry,
  AuditLog,
  EmailVerificationRecord,
  EmailVerificationRepository,
  DecisionAction,
  DecisionInput,
  Encryptor,
  DecisionOutcome,
  AuditFilters,
  AuditPage,
  DependencyKind,
  FederatedAccountRecord,
  FederatedAccountRepository,
  FederatedProvider,
  IntegrationCategory,
  IntegrationRecord,
  IntegrationAuthType,
  IntegrationCreation,
  IntegrationCredentialDraft,
  IntegrationCredentialRecord,
  IntegrationCredentialRepository,
  IntegrationDraft,
  IntegrationRepository,
  IntegrationResourceRecord,
  IntegrationResourceRepository,
  IntegrationSyncKind,
  IntegrationSyncRecord,
  IntegrationSyncRepository,
  IntegrationSyncStatus,
  IntegrationState,
  Level,
  MembershipRecord,
  ProjectedMetricRecord,
  RecommendationFilters,
  RecommendationRecord,
  RecommendationRepository,
  RecommendationStatus,
  NotificationKind,
  NotificationRecord,
  PasswordResetRecord,
  PasswordResetRepository,
  NotificationRepository,
  OrganizationSettingsRecord,
  RiskLevel,
  ScenarioLeverKind,
  SettingsRepository,
  SimulationRecord,
  SimulationRepository,
  SimulationStatus,
  WebhookRecord,
  WebhookRepository,
  WebhookState,
  ProcessConfigRecord,
  ProcessConfigRepository,
  ProcessDependencyRecord,
  ProcessEdgeRecord,
  ProcessEnvironment,
  ProcessNodeRecord,
  ProcessRecord,
  AiChangeQuery,
  AiChangeRepository,
  ProcessRepository,
  ProcessStage,
  SessionRecord,
  SessionRepository,
  UserMfaRecord,
  UserRecord,
  UserRepository,
  MfaBackupCodeRepository,
  MfaChallengePurpose,
  MfaChallengeRecord,
  MfaChallengeRepository,
  BaselineStore,
  ConditionRecord,
  ConditionStore,
  EventPage,
  EventQuery,
  EventRepository,
  EventWriteResult,
  SignalRepository,
  StalePendingEvent,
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
  free: "FREE",
  starter: "STARTER",
  growth: "GROWTH",
  business: "BUSINESS",
  enterprise: "ENTERPRISE",
} as const satisfies Record<Plan, string>;

const OUTCOME_TO_DB = {
  success: "SUCCESS",
  failure: "FAILURE",
  retry: "RETRY",
  timeout: "TIMEOUT",
  degraded: "DEGRADED",
  neutral: "NEUTRAL",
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
  private readonly logger = new Logger(PrismaEventRepository.name);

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
      // Newest first so a truncated burst is the current traffic, not the
      // oldest 2k of a flood. Reversed below for chronological detectors.
      orderBy: [{ timestamp: "desc" }, { id: "desc" }],
      take: DETECTION_WINDOW_EVENT_LIMIT,
    });
    return rows.reverse().map(fromEventRow);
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
        ...(query.refs?.length || cursor
          ? {
              AND: [
                ...(query.refs?.length
                  ? [
                      query.refs.length === 1
                        ? { metadata: { path: ["ref"], equals: query.refs[0] } }
                        : {
                            OR: query.refs.map((ref) => ({
                              metadata: { path: ["ref"], equals: ref },
                            })),
                          },
                    ]
                  : []),
                // Keyset predicate: strictly older, or same instant with a lower id.
                ...(cursor
                  ? [
                      {
                        OR: [
                          { timestamp: { lt: BigInt(cursor.timestamp) } },
                          { timestamp: BigInt(cursor.timestamp), id: { lt: cursor.id } },
                        ],
                      },
                    ]
                  : []),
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

  async claimForProcessing(
    organizationId: string,
    id: string,
    from: readonly ProcessingStatus[],
  ): Promise<boolean> {
    if (from.length === 0) return false;
    const result = await this.prisma.event.updateMany({
      where: {
        id,
        organizationId,
        processingStatus: { in: from.map((status) => PROCESSING_TO_DB[status] as never) },
      },
      data: {
        processingStatus: "PROCESSING",
        processingError: null,
      },
    });
    return result.count > 0;
  }

  async listStalePending(beforeMs: number, limit: number): Promise<StalePendingEvent[]> {
    // Cross-tenant listing of organization ids is the only privileged step
    // (SECURITY DEFINER, ids only). Each event read then sets
    // app.organization_id and never rls_bypass, so insidemap_app without
    // BYPASSRLS can still recover stuck pending rows.
    const organizations = await this.listOrganizationIdsForRecovery();
    this.logger.log(
      { organizations: organizations.length, limit },
      "event recovery scan (SECURITY DEFINER org list; per-org RLS for events)",
    );

    const collected: StalePendingEvent[] = [];
    const before = BigInt(Math.trunc(beforeMs));

    for (const organizationId of organizations) {
      if (collected.length >= limit) break;
      const remaining = limit - collected.length;
      const rows = await runWithOrganizationRls(organizationId, () =>
        this.prisma.event.findMany({
          where: {
            organizationId,
            processingStatus: "PENDING",
            receivedAt: { lt: before },
          },
          orderBy: [{ receivedAt: "asc" }, { id: "asc" }],
          take: remaining,
          select: { id: true, organizationId: true, processId: true, source: true },
        }),
      );
      for (const row of rows) {
        collected.push({
          organizationId: row.organizationId,
          eventId: row.id,
          scopeKey: scopeKeyFor({ processId: row.processId, source: row.source }),
        });
      }
    }

    return collected;
  }

  /**
   * Organization ids for the recovery sweep. Not rls_bypass: a SECURITY DEFINER
   * function owned by the migration role returns only `id`.
   */
  private async listOrganizationIdsForRecovery(): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM app_list_organization_ids()
    `;
    return rows.map((row) => row.id);
  }

  async pendingBacklog(): Promise<{ pendingCount: number; oldestReceivedAt: number | null }> {
    const rows = await this.prisma.$queryRaw<
      Array<{ pending_count: bigint; oldest_received_at: bigint | null }>
    >`
      SELECT pending_count, oldest_received_at FROM app_pending_event_backlog()
    `;
    const row = rows[0];
    return {
      pendingCount: row ? Number(row.pending_count) : 0,
      oldestReceivedAt: row?.oldest_received_at == null ? null : Number(row.oldest_received_at),
    };
  }

  async countByOrganization(organizationId: string): Promise<number> {
    return this.prisma.event.count({ where: { organizationId } });
  }

  async hasAny(organizationId: string): Promise<boolean> {
    const row = await this.prisma.event.findFirst({
      where: { organizationId },
      select: { id: true },
    });
    return row !== null;
  }

  async countReceivedBetween(organizationId: string, fromMs: number, toMs: number): Promise<number> {
    return this.prisma.event.count({
      where: {
        organizationId,
        receivedAt: { gte: BigInt(Math.trunc(fromMs)), lt: BigInt(Math.trunc(toMs)) },
      },
    });
  }

  async deleteOlderThan(organizationId: string, beforeMs: number): Promise<number> {
    const result = await this.prisma.event.deleteMany({
      where: {
        organizationId,
        timestamp: { lt: BigInt(Math.trunc(beforeMs)) },
      },
    });
    return result.count;
  }

  async lastEventAtByProcess(
    organizationId: string,
    processIds: readonly string[],
  ): Promise<Map<string, number>> {
    if (processIds.length === 0) return new Map();

    // One grouped aggregate for every process on the page. Served by the
    // `(organizationId, processId, timestamp)` index rather than scanning.
    const groups = await this.prisma.event.groupBy({
      by: ["processId"],
      where: { organizationId, processId: { in: [...processIds] } },
      _max: { timestamp: true },
    });

    const latest = new Map<string, number>();
    for (const group of groups) {
      if (group.processId === null || group._max.timestamp === null) continue;
      latest.set(group.processId, Number(group._max.timestamp));
    }
    return latest;
  }

  /**
   * Delivery totals per source, counted by Postgres.
   *
   * Raw SQL rather than `groupBy` because the lag term averages a difference
   * between two columns, which Prisma's aggregate API cannot express — and
   * fetching the rows to subtract them in JavaScript is the exact truncation
   * this method exists to remove.
   *
   * Served by `events_org_time_id`. Tenancy is in the `WHERE` and interpolated
   * as a parameter, never concatenated. `GREATEST(…, 0)` mirrors
   * `ingestionLagMs`: a source clock running ahead produces a negative
   * difference, which is a clock problem, not negative lag.
   */
  async deliveryStatsBySource(
    organizationId: string,
    from: number,
    to: number,
  ): Promise<DeliveryStatsBySource[]> {
    const rows = await this.prisma.$queryRaw<
      Array<{
        source: string;
        total: bigint;
        failures: bigint;
        businessFailures: bigint;
        avgLagMs: number | null;
        lastEventAt: bigint | null;
      }>
    >`
      SELECT source,
             COUNT(*)                                                       AS total,
             COUNT(*) FILTER (WHERE "processingStatus" = 'FAILED')          AS failures,
             COUNT(*) FILTER (WHERE outcome IN ('FAILURE', 'TIMEOUT'))      AS "businessFailures",
             AVG(GREATEST("receivedAt" - "timestamp", 0))::float8           AS "avgLagMs",
             MAX("timestamp")                                               AS "lastEventAt"
      FROM events
      WHERE "organizationId" = ${organizationId}
        AND "timestamp" >= ${BigInt(from)}
        AND "timestamp" <= ${BigInt(to)}
      GROUP BY source
    `;

    return rows.map((row) => ({
      source: row.source,
      total: Number(row.total),
      failures: Number(row.failures),
      businessFailures: Number(row.businessFailures),
      avgLagMs: row.avgLagMs ?? 0,
      lastEventAt: row.lastEventAt === null ? 0 : Number(row.lastEventAt),
    }));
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
    actorType: event.actorType ? (ACTOR_TYPE_TO_DB[event.actorType] as never) : null,
    actorLogin: event.actorLogin ?? null,
    aiAgentVendor: event.ai?.agentVendor ?? null,
    aiAgentSessionId: event.ai?.agentSessionId ?? null,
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
    actorType: row.actorType ? (ACTOR_TYPE_FROM_DB[row.actorType] ?? "unknown") : "unknown",
    actorLogin: row.actorLogin,
    ai: aiFromRow(row),
  };
}

const ACTOR_TYPE_TO_DB = {
  human: "HUMAN",
  ai_agent: "AI_AGENT",
  automation: "AUTOMATION",
  unknown: "UNKNOWN",
} as const satisfies Record<ActorType, string>;

const ACTOR_TYPE_FROM_DB: Record<string, ActorType> = invert(ACTOR_TYPE_TO_DB);

function aiFromRow(row: EventRow): CanonicalEvent["ai"] {
  const metadata = (row.metadata ?? {}) as Record<string, unknown>;
  const stored = asRecord(metadata.ai);
  if (!row.aiAgentVendor && !row.aiAgentSessionId && stored === null) return null;
  const rawRules = stored && Array.isArray(stored.detection_rules) ? stored.detection_rules : [];
  const detectionRules: DetectionRuleHit[] = [];
  for (const entry of rawRules) {
    const rule = asRecord(entry);
    if (!rule) continue;
    const id = rule.id;
    const confidence = rule.confidence;
    const detail = rule.detail;
    if (id !== "r1_bot_allowlist" && id !== "r2_co_authored_by" && id !== "r3_agent_session" && id !== "r4_manual_label") {
      continue;
    }
    if (confidence !== "high" && confidence !== "medium" && confidence !== "low") continue;
    if (typeof detail !== "string") continue;
    detectionRules.push({ id, confidence, detail });
  }
  return {
    actorIsAgent: row.actorType === "AI_AGENT",
    agentVendor: row.aiAgentVendor,
    agentName: row.aiAgentVendor,
    agentSessionId: row.aiAgentSessionId,
    sessionUrl: typeof stored?.session_url === "string" ? stored.session_url : null,
    detectionRules,
    confidence: typeof stored?.confidence === "number" ? stored.confidence : null,
    initiatedBy: typeof stored?.initiated_by === "string" ? stored.initiated_by : null,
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

  async findOpenByFingerprint(organizationId: string, fingerprint: string): Promise<Signal | null> {
    const row = await this.prisma.signal.findFirst({
      where: { organizationId, fingerprint, state: { not: "RESOLVED" as never } },
      include: { evidence: true, hypotheses: true },
    });
    return row ? fromSignalRow(row) : null;
  }

  async findOpenByScope(organizationId: string, scopeKey: string): Promise<Signal[]> {
    const rows = await this.prisma.signal.findMany({
      where: { organizationId, scopeKey, state: { not: "RESOLVED" as never } },
      include: { evidence: true, hypotheses: true },
      // One scope should hold a handful of open signals; a tenant whose
      // detection is misconfigured could hold thousands, and this runs inside
      // the ingestion path where a single unbounded read stalls the queue.
      take: 500,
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

  async deleteOlderThan(organizationId: string, beforeMs: number): Promise<number> {
    const result = await this.prisma.signal.deleteMany({
      where: {
        organizationId,
        lastSeenAt: { lt: BigInt(Math.trunc(beforeMs)) },
      },
    });
    return result.count;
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
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ENCRYPTOR) private readonly encryptor: Encryptor,
  ) {}

  async findByPrefix(prefix: string): Promise<ApiKeyRecord | null> {
    // The prefix is the lookup key; the organization is the result, not the input.
    const row = await runWithRls({ bypass: true }, () => this.prisma.apiKey.findUnique({
      where: { prefix },
      // Joined rather than fetched separately: the webhook guard needs the
      // integration's lifecycle state on every single delivery, and a second
      // round trip there would be paid by every provider event we accept.
      include: {
        integration: { select: { id: true, state: true, vendor: true, externalId: true } },
      },
    }));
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
      webhookSecret: decryptSecret(this.encryptor, row.webhookSecret),
      webhookSecretPrevious: decryptSecret(this.encryptor, row.webhookSecretPrevious),
      webhookSecretPreviousExpiresAt: row.webhookSecretPreviousExpiresAt?.getTime() ?? null,
      integration:
        row.integration === null
          ? null
          : {
              id: row.integration.id,
              state: INTEGRATION_STATE_FROM_DB[row.integration.state]!,
              vendor: row.integration.vendor,
              externalId: row.integration.externalId,
            },
    };
  }

  async touchLastUsed(id: string, at: number): Promise<void> {
    await this.prisma.apiKey.update({
      where: { id },
      data: { lastUsedAt: new Date(at) },
    });
  }

  async listForOrganization(organizationId: string): Promise<ApiKeyRecord[]> {
    const rows = await this.prisma.apiKey.findMany({
      // `hash`, `webhookSecret` and `webhookSecretPrevious` are deliberately
      // absent from the projection: a management listing has no use for them,
      // and a column that is never selected cannot escape through a response
      // shape someone widens later.
      select: {
        id: true,
        organizationId: true,
        name: true,
        prefix: true,
        scopes: true,
        createdAt: true,
        lastUsedAt: true,
        expiresAt: true,
        revokedAt: true,
      },
      where: { organizationId },
      orderBy: { createdAt: "desc" },
      // Bounded like every other listing. A tenant that has minted thousands of
      // credentials is exactly the one whose management page must not try to
      // render them all at once.
      take: 200,
    });

    return rows.map((row) => ({
      id: row.id,
      organizationId: row.organizationId,
      name: row.name,
      prefix: row.prefix,
      hash: "",
      scopes: row.scopes,
      createdAt: row.createdAt.getTime(),
      lastUsedAt: row.lastUsedAt?.getTime() ?? null,
      expiresAt: row.expiresAt?.getTime() ?? null,
      revokedAt: row.revokedAt?.getTime() ?? null,
      webhookSecret: null,
      webhookSecretPrevious: null,
      webhookSecretPreviousExpiresAt: null,
      // Not projected: a management listing has no use for it, and an unselected
      // column cannot escape through a response shape someone widens later.
      integration: null,
    }));
  }
}

@Injectable()
export class PrismaAccountRepository implements AccountRepository {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ENCRYPTOR) private readonly encryptor: Encryptor,
  ) {}

  async createAccount(draft: AccountDraft): Promise<AccountCreation> {
    const { organization, apiKey, owner } = draft;

    try {
      // One transaction, because an organization without its first key is a
      // tenant nobody can reach, a key without its organization is a credential
      // that authenticates into nothing, and an organization without its owner
      // is a tenant no person can sign into — the console resolves every
      // session through a membership, so a missing one locks everybody out.
      // None of the three is a state worth being able to observe.
      await runWithRls({ organizationId: organization.id, userId: owner.userId }, () =>
        this.prisma.$transaction([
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
            webhookSecret: encryptSecret(this.encryptor, apiKey.webhookSecret),
            createdAt: new Date(apiKey.createdAt),
          },
        }),
        this.prisma.user.create({
          data: {
            id: owner.userId,
            email: owner.email,
            name: owner.name,
            passwordHash: owner.passwordHash,
            avatarTone: owner.avatarTone,
            status: "ACTIVE",
            // Unverified: nobody has proven they control this address yet. The
            // account works — locking a new tenant out of its own console until
            // a link is clicked would be a poor trade — but the state is
            // recorded rather than assumed.
            emailVerifiedAt: null,
            createdAt: new Date(owner.createdAt),
          },
        }),
        this.prisma.membership.create({
          data: {
            id: owner.membershipId,
            organizationId: organization.id,
            userId: owner.userId,
            role: "OWNER",
            status: "ACTIVE",
            invitedAt: new Date(owner.createdAt),
            joinedAt: new Date(owner.createdAt),
          },
        }),
        // Settings are created with the tenant so every organization has exactly
        // one row from the start; created lazily, two concurrent writes would
        // race for a table whose whole contract is one row per tenant.
        this.prisma.organizationSettings.create({
          data: { organizationId: organization.id },
        }),
      ]),
      );
    } catch (error) {
      // Two collisions are expected outcomes and are reported differently,
      // because the caller can act on each: pick another name, or sign in.
      if (isUniqueViolationOn(error, "slug")) return { created: false, conflict: "slug" };
      if (isUniqueViolationOn(error, "email")) return { created: false, conflict: "email" };

      // A prefix collision is 48 bits of randomness landing twice and means
      // something is wrong with the generator, so it propagates as a 500 rather
      // than being reported to the caller as "that name is taken".
      throw error;
    }

    return { created: true, organization };
  }

  async findOrganizationById(id: string): Promise<Organization | null> {
    const row = await this.prisma.organization.findUnique({ where: { id } });
    if (!row) return null;

    return {
      id: row.id,
      name: row.name,
      slug: row.slug,
      plan: PLAN_FROM_DB[row.plan] ?? "free",
      region: row.region,
      createdAt: row.createdAt.getTime(),
    };
  }

  async updatePlan(organizationId: string, plan: Plan): Promise<void> {
    await this.prisma.organization.update({
      where: { id: organizationId },
      data: { plan: PLAN_TO_DB[plan] },
    });
  }

  async listOrganizationIds(): Promise<string[]> {
    const rows = await runWithRls({ bypass: true }, () =>
      this.prisma.organization.findMany({ select: { id: true } }),
    );
    return rows.map((row) => row.id);
  }
}

const PLAN_FROM_DB: Record<string, Plan> = invert(PLAN_TO_DB);

function isUniqueViolationOn(error: unknown, column: string): boolean {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") {
    return false;
  }

  const target = error.meta?.["target"];
  if (Array.isArray(target)) return target.includes(column);
  // Some drivers report the constraint name instead of the column list.
  return typeof target === "string" && target.includes(column);
}

// ── restored after a merge dropped them ─────────────────────────────────────
//
// These adapters were lost when two branches touched this file at once: the
// conflict was resolved in favour of the side that added account provisioning,
// which silently removed the identity adapters the other side had added. The
// result compiled nowhere and booted with no user repository at all, so every
// session — and therefore the console — was unreachable on both drivers.

@Injectable()
export class PrismaUserRepository implements UserRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findById(id: string): Promise<UserRecord | null> {
    const row = await this.prisma.user.findUnique({ where: { id } });
    return row ? toUserRecord(row) : null;
  }

  async findByEmail(email: string): Promise<UserRecord | null> {
    // Addresses are stored lowercased on write, so an exact match on the
    // normalised value uses the unique index instead of a case-insensitive
    // filter that could not.
    const row = await this.prisma.user.findUnique({ where: { email: normaliseEmail(email) } });
    return row ? toUserRecord(row) : null;
  }

  async create(user: UserRecord): Promise<UserRecord> {
    const row = await this.prisma.user.create({
      data: {
        id: user.id,
        email: normaliseEmail(user.email),
        name: user.name,
        passwordHash: user.passwordHash,
        status: ACCOUNT_STATUS_TO_DB[user.status],
        mfaEnabled: user.mfaEnabled,
        avatarTone: user.avatarTone,
        emailVerifiedAt: user.emailVerifiedAt === null ? null : new Date(user.emailVerifiedAt),
        lastActiveAt: user.lastActiveAt === null ? null : new Date(user.lastActiveAt),
        createdAt: new Date(user.createdAt),
      },
    });
    return toUserRecord(row);
  }

  async updatePasswordHash(id: string, passwordHash: string): Promise<void> {
    await this.prisma.user.update({ where: { id }, data: { passwordHash } });
  }

  async touchLastActive(id: string, at: number): Promise<void> {
    await this.prisma.user.update({ where: { id }, data: { lastActiveAt: new Date(at) } });
  }

  async markEmailVerified(id: string, at: number): Promise<void> {
    await this.prisma.user.update({ where: { id }, data: { emailVerifiedAt: new Date(at) } });
  }

  async activateInvited(id: string, at: number): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.user.updateMany({ where: { id, status: "INVITED" }, data: { status: "ACTIVE" } }),
      this.prisma.membership.updateMany({
        where: { userId: id, status: "INVITED", revokedAt: null },
        data: { status: "ACTIVE", joinedAt: new Date(at) },
      }),
    ]);
  }

  async findMfa(userId: string): Promise<UserMfaRecord | null> {
    const row = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        mfaEnabled: true,
        mfaSecretEncrypted: true,
        mfaPendingSecretEncrypted: true,
      },
    });
    if (!row) return null;
    return {
      userId: row.id,
      enabled: row.mfaEnabled,
      secretEncrypted: row.mfaSecretEncrypted,
      pendingSecretEncrypted: row.mfaPendingSecretEncrypted,
    };
  }

  async setMfaPendingSecret(userId: string, encrypted: string | null): Promise<void> {
    await this.prisma.user.update({
      where: { id: userId },
      data: { mfaPendingSecretEncrypted: encrypted },
    });
  }

  async confirmMfa(userId: string, secretEncrypted: string): Promise<void> {
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        mfaEnabled: true,
        mfaSecretEncrypted: secretEncrypted,
        mfaPendingSecretEncrypted: null,
      },
    });
  }

  async disableMfa(userId: string): Promise<void> {
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        mfaEnabled: false,
        mfaSecretEncrypted: null,
        mfaPendingSecretEncrypted: null,
      },
    });
  }

  async findMembership(userId: string, organizationId: string): Promise<MembershipRecord | null> {
    const row = await this.prisma.membership.findUnique({
      where: { organizationId_userId: { organizationId, userId } },
    });
    // A revoked membership is reported as absent so no caller can act on one by
    // forgetting to check the field.
    if (!row || row.revokedAt !== null) return null;
    return toMembershipRecord(row);
  }

  async inviteMember(input: {
    organizationId: string;
    email: string;
    name: string;
    role: string;
    team: string | null;
    userId: string;
    membershipId: string;
    at: number;
  }): Promise<{ user: UserRecord; membership: MembershipRecord } | null> {
    const email = normaliseEmail(input.email);

    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.user.findUnique({ where: { email } });

      if (existing) {
        const live = await tx.membership.findUnique({
          where: { organizationId_userId: { organizationId: input.organizationId, userId: existing.id } },
        });

        // A live membership is a conflict, not something to overwrite —
        // silently resetting somebody's role by re-inviting them would be a
        // privilege change disguised as an invitation.
        if (live && live.revokedAt === null) return null;

        // A previously revoked membership is reinstated rather than duplicated:
        // the unique index forbids a second row, and the history is worth
        // keeping on the same one.
        const membership = live
          ? await tx.membership.update({
              where: { id: live.id },
              data: {
                role: ROLE_TO_DB[input.role as keyof typeof ROLE_TO_DB] ?? "VIEWER",
                team: input.team,
                status: "ACTIVE",
                revokedAt: null,
                invitedAt: new Date(input.at),
              },
            })
          : await tx.membership.create({
              data: {
                id: input.membershipId,
                organizationId: input.organizationId,
                userId: existing.id,
                role: ROLE_TO_DB[input.role as keyof typeof ROLE_TO_DB] ?? "VIEWER",
                team: input.team,
                status: "ACTIVE",
                invitedAt: new Date(input.at),
              },
            });

        return { user: toUserRecord(existing), membership: toMembershipRecord(membership) };
      }

      const user = await tx.user.create({
        data: {
          id: input.userId,
          email,
          name: input.name,
          // No password. The account cannot be signed into until the person
          // sets one through the reset flow, so an invitation never creates a
          // credential somebody else chose.
          passwordHash: "",
          status: "INVITED",
          avatarTone: Math.floor(Math.random() * 8),
          createdAt: new Date(input.at),
        },
      });

      const membership = await tx.membership.create({
        data: {
          id: input.membershipId,
          organizationId: input.organizationId,
          userId: user.id,
          role: ROLE_TO_DB[input.role as keyof typeof ROLE_TO_DB] ?? "VIEWER",
          team: input.team,
          status: "INVITED",
          invitedAt: new Date(input.at),
        },
      });

      return { user: toUserRecord(user), membership: toMembershipRecord(membership) };
    });
  }

  async updateMembershipRole(
    organizationId: string,
    userId: string,
    role: string,
  ): Promise<MembershipRecord | null> {
    const moved = await this.prisma.membership.updateMany({
      where: { organizationId, userId, revokedAt: null },
      data: { role: ROLE_TO_DB[role as keyof typeof ROLE_TO_DB] ?? "VIEWER" },
    });

    if (moved.count === 0) return null;

    const membership = await this.prisma.membership.findUnique({
      where: { organizationId_userId: { organizationId, userId } },
    });

    return membership ? toMembershipRecord(membership) : null;
  }

  async revokeMembership(organizationId: string, userId: string, at: number): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const revoked = await tx.membership.updateMany({
        where: { organizationId, userId, revokedAt: null },
        data: { revokedAt: new Date(at), status: "SUSPENDED" },
      });

      if (revoked.count === 0) return false;

      // Access ends now, not when the access token happens to expire. Leaving
      // the sessions alive would give a removed member up to fifteen more
      // minutes inside the tenant.
      await tx.session.updateMany({
        where: { organizationId, userId, revokedAt: null },
        data: { revokedAt: new Date(at) },
      });

      return true;
    });
  }

  async countActiveOwners(organizationId: string): Promise<number> {
    return this.prisma.membership.count({
      where: { organizationId, role: "OWNER", revokedAt: null },
    });
  }

  async listOrganizationMembers(
    organizationId: string,
  ): Promise<Array<{ user: UserRecord; membership: MembershipRecord }>> {
    const rows = await this.prisma.membership.findMany({
      where: { organizationId, revokedAt: null },
      include: { user: true },
      orderBy: { joinedAt: "asc" },
      // Bounded even though a team is usually small: `organizations` counts
      // members from this result, and an enterprise tenant is exactly the one
      // where an unbounded join would hurt.
      take: 1_000,
    });

    return rows.map((row) => ({
      user: toUserRecord(row.user),
      membership: toMembershipRecord(row),
    }));
  }

  async listMemberships(userId: string): Promise<MembershipRecord[]> {
    const rows = await this.prisma.membership.findMany({
      where: { userId, revokedAt: null },
      orderBy: { invitedAt: "asc" },
    });
    return rows.map(toMembershipRecord);
  }

  async upsertMembership(membership: MembershipRecord): Promise<MembershipRecord> {
    const data = {
      role: ROLE_TO_DB[membership.role as DomainRole] ?? "VIEWER",
      team: membership.team,
      status: ACCOUNT_STATUS_TO_DB[membership.status],
      joinedAt: membership.joinedAt === null ? null : new Date(membership.joinedAt),
      revokedAt: membership.revokedAt === null ? null : new Date(membership.revokedAt),
    };

    const row = await this.prisma.membership.upsert({
      where: {
        organizationId_userId: {
          organizationId: membership.organizationId,
          userId: membership.userId,
        },
      },
      create: {
        id: membership.id,
        organizationId: membership.organizationId,
        userId: membership.userId,
        ...data,
      },
      update: data,
    });

    return toMembershipRecord(row);
  }
}

@Injectable()
export class PrismaSessionRepository implements SessionRepository {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ENCRYPTOR) private readonly encryptor: Encryptor,
  ) {}

  async create(session: SessionRecord): Promise<SessionRecord> {
    const row = await this.prisma.session.create({
      data: {
        id: session.id,
        userId: session.userId,
        organizationId: session.organizationId,
        refreshTokenHash: session.refreshTokenHash,
        ip: session.ip,
        userAgent: session.userAgent,
        createdAt: new Date(session.createdAt),
        lastUsedAt: new Date(session.lastUsedAt),
        expiresAt: new Date(session.expiresAt),
      },
    });
    return toSessionRecord(row, this.encryptor);
  }

  async findByRefreshHash(hash: string): Promise<SessionRecord | null> {
    // The hash is the credential. The organization is on the row it finds.
    const row = await runWithRls({ bypass: true }, () =>
      this.prisma.session.findUnique({ where: { refreshTokenHash: hash } }),
    );
    return row ? toSessionRecord(row, this.encryptor) : null;
  }

  async findById(id: string): Promise<SessionRecord | null> {
    const row = await this.prisma.session.findUnique({ where: { id } });
    return row ? toSessionRecord(row, this.encryptor) : null;
  }

  async revoke(id: string, at: number): Promise<void> {
    await this.prisma.session.updateMany({
      where: { id, revokedAt: null },
      data: { revokedAt: new Date(at) },
    });
  }

  async revokeAllForUser(userId: string, at: number): Promise<void> {
    await runWithRls({ userId }, () =>
      this.prisma.session.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date(at) },
      }),
    );
  }

  async revokeAllForUserInOrganization(userId: string, organizationId: string, at: number): Promise<void> {
    await this.prisma.session.updateMany({
      where: { userId, organizationId, revokedAt: null },
      data: { revokedAt: new Date(at) },
    });
  }

  async markRotated(
    id: string,
    rotatedToId: string,
    at: number,
    successorRefreshToken: string,
    graceExpiresAt: number,
  ): Promise<void> {
    await this.prisma.session.update({
      where: { id },
      data: {
        rotatedToId,
        revokedAt: new Date(at),
        graceRefreshEncrypted: encryptSecret(this.encryptor, successorRefreshToken),
        graceExpiresAt: new Date(graceExpiresAt),
      },
    });
  }
}

@Injectable()
export class PrismaAuditLog implements AuditLog {
  constructor(private readonly prisma: PrismaService) {}

  async record(entry: AuditEntry): Promise<void> {
    const scope = entry.organizationId
      ? { organizationId: entry.organizationId, userId: entry.actorUserId ?? "" }
      : { auditUnscoped: true, organizationId: "" };
    await runWithRls(scope, () => this.prisma.auditLog.create({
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
        status: AUDIT_STATUS_TO_DB[entry.status],
        ip: entry.ip,
        userAgent: entry.userAgent,
        requestId: entry.requestId,
        metadata: entry.metadata as Prisma.InputJsonValue,
        occurredAt: BigInt(entry.occurredAt),
      },
    }));
  }

  async page(
    organizationId: string,
    filters: AuditFilters,
    limit: number,
    cursor?: string,
  ): Promise<AuditPage> {
    const decoded = cursor ? decodeCursor(cursor) : null;
    const take = clampLimit(limit);

    const where = {
      organizationId,
      ...(filters.actions?.length ? { action: { in: filters.actions } } : {}),
      ...(filters.statuses?.length
        ? { status: { in: filters.statuses.map((status) => AUDIT_STATUS_TO_DB[status]) } }
        : {}),
      ...(filters.actorUserId ? { actorUserId: filters.actorUserId } : {}),
      ...(filters.from !== undefined || filters.to !== undefined
        ? {
            occurredAt: {
              ...(filters.from !== undefined ? { gte: BigInt(Math.trunc(filters.from)) } : {}),
              ...(filters.to !== undefined ? { lte: BigInt(Math.trunc(filters.to)) } : {}),
            },
          }
        : {}),
      ...(filters.search
        ? {
            OR: [
              { action: { contains: filters.search, mode: "insensitive" as const } },
              { actorEmail: { contains: filters.search, mode: "insensitive" as const } },
              { actorName: { contains: filters.search, mode: "insensitive" as const } },
              { resourceId: { contains: filters.search, mode: "insensitive" as const } },
            ],
          }
        : {}),
    };

    // Total and page in parallel: the console shows "of 4,182" beside the rows,
    // and counting after fetching would double the latency of every page.
    const [total, rows] = await Promise.all([
      this.prisma.auditLog.count({ where }),
      this.prisma.auditLog.findMany({
        where: decoded
          ? {
              ...where,
              OR: [
                { occurredAt: { lt: BigInt(decoded.timestamp) } },
                { occurredAt: BigInt(decoded.timestamp), id: { lt: decoded.id } },
              ],
            }
          : where,
        // Id breaks ties so two rows in the same millisecond are neither
        // skipped nor repeated across pages.
        orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
        take: take + 1,
      }),
    ]);

    const hasMore = rows.length > take;
    const page = hasMore ? rows.slice(0, take) : rows;
    const last = page[page.length - 1];

    return {
      items: page.map(toAuditEntry),
      total,
      hasMore,
      nextCursor:
        hasMore && last ? encodeCursor({ timestamp: Number(last.occurredAt), id: last.id }) : null,
    };
  }

  async list(organizationId: string, limit: number): Promise<AuditEntry[]> {
    const rows = await this.prisma.auditLog.findMany({
      where: { organizationId },
      orderBy: { occurredAt: "desc" },
      take: clampLimit(limit),
    });

    return rows.map(toAuditEntry);
  }
}

/**
 * Process configuration, in Postgres.
 *
 * `costPerFailure` is a `Decimal` column and is converted here rather than in the
 * domain: money is stored exactly, and the conversion to a JavaScript number
 * happens once, at the boundary, where the precision loss is visible and bounded
 * by the column's own scale.
 */
@Injectable()
export class PrismaProcessConfigRepository implements ProcessConfigRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findByScopeKey(
    organizationId: string,
    scopeKey: string,
  ): Promise<ProcessConfigRecord | null> {
    const row = await this.prisma.processConfig.findUnique({
      where: { organizationId_scopeKey: { organizationId, scopeKey } },
    });

    // An archived process keeps its events and signals but stops contributing
    // its configuration, so a retired cost basis cannot quietly keep pricing
    // failures.
    if (!row || row.archivedAt !== null) return null;

    return {
      organizationId: row.organizationId,
      scopeKey: row.scopeKey,
      displayName: row.displayName,
      businessImpact: row.businessImpact,
      slaTargetMs: row.slaTargetMs,
      costPerFailure: row.costPerFailure === null ? null : Number(row.costPerFailure),
      currency: toCurrency(row.currency),
      detectionWindowMs: row.detectionWindowMs,
    };
  }
}

@Injectable()
export class PrismaEmailVerificationRepository implements EmailVerificationRepository {
  constructor(private readonly prisma: PrismaService) {}

  async create(record: EmailVerificationRecord): Promise<void> {
    await this.prisma.emailVerificationToken.create({
      data: {
        id: record.id,
        userId: record.userId,
        tokenHash: record.tokenHash,
        email: record.email,
        createdAt: new Date(record.createdAt),
        expiresAt: new Date(record.expiresAt),
      },
    });
  }

  async findByTokenHash(tokenHash: string): Promise<EmailVerificationRecord | null> {
    const row = await this.prisma.emailVerificationToken.findUnique({ where: { tokenHash } });
    if (!row) return null;

    return {
      id: row.id,
      userId: row.userId,
      tokenHash: row.tokenHash,
      email: row.email,
      createdAt: row.createdAt.getTime(),
      expiresAt: row.expiresAt.getTime(),
      consumedAt: row.consumedAt?.getTime() ?? null,
    };
  }

  async consume(id: string, userId: string, at: number): Promise<void> {
    // One transaction: a token spent without the verification landing would
    // leave a person unable to verify and unable to reuse their link.
    await this.prisma.$transaction([
      this.prisma.emailVerificationToken.updateMany({
        where: { id, consumedAt: null },
        data: { consumedAt: new Date(at) },
      }),
      this.prisma.user.update({
        where: { id: userId },
        data: { emailVerifiedAt: new Date(at) },
      }),
    ]);
  }

  async invalidateOutstanding(userId: string, at: number): Promise<void> {
    await this.prisma.emailVerificationToken.updateMany({
      where: { userId, consumedAt: null },
      data: { consumedAt: new Date(at) },
    });
  }
}

const AUDIT_STATUS_TO_DB = {
  success: "SUCCESS",
  failure: "FAILURE",
  denied: "DENIED",
} as const;

function toSessionRecord(row: {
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
  graceRefreshEncrypted: string | null;
  graceExpiresAt: Date | null;
}, encryptor: Encryptor): SessionRecord {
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
    graceRefreshToken: decryptSecret(encryptor, row.graceRefreshEncrypted),
    graceExpiresAt: row.graceExpiresAt?.getTime() ?? null,
  };
}

/**
 * The column is free text, so an unrecognised value falls back to EUR rather
 * than propagating a currency the rest of the system cannot type.
 */
function toCurrency(value: string): CurrencyCode {
  return value === "USD" || value === "GBP" || value === "EUR" ? value : "EUR";
}

const ACCOUNT_STATUS_TO_DB = {
  active: "ACTIVE",
  invited: "INVITED",
  suspended: "SUSPENDED",
} as const;

const ACCOUNT_STATUS_FROM_DB: Readonly<Record<string, AccountStatus>> = {
  ACTIVE: "active",
  INVITED: "invited",
  SUSPENDED: "suspended",
};

const ROLE_TO_DB = {
  owner: "OWNER",
  admin: "ADMIN",
  operator: "OPERATOR",
  analyst: "ANALYST",
  viewer: "VIEWER",
} as const;

type DomainRole = keyof typeof ROLE_TO_DB;

function normaliseEmail(email: string): string {
  return email.trim().toLowerCase();
}

function toUserRecord(row: {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
  status: string;
  mfaEnabled: boolean;
  avatarTone: number;
  emailVerifiedAt: Date | null;
  lastActiveAt: Date | null;
  createdAt: Date;
}): UserRecord {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    passwordHash: row.passwordHash,
    status: ACCOUNT_STATUS_FROM_DB[row.status] ?? "suspended",
    mfaEnabled: row.mfaEnabled,
    avatarTone: row.avatarTone,
    emailVerifiedAt: row.emailVerifiedAt?.getTime() ?? null,
    lastActiveAt: row.lastActiveAt?.getTime() ?? null,
    createdAt: row.createdAt.getTime(),
  };
}

function toMembershipRecord(row: {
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
    role: row.role.toLowerCase(),
    team: row.team,
    status: ACCOUNT_STATUS_FROM_DB[row.status] ?? "suspended",
    joinedAt: row.joinedAt?.getTime() ?? null,
    revokedAt: row.revokedAt?.getTime() ?? null,
  };
}

/**
 * Processes, their authored topology, and their declared dependencies.
 *
 * Read-only on purpose for now: the console renders process maps but does not
 * yet author them, and an unused write path is a surface with no test behind it.
 *
 * Nothing here computes a metric. Every query is scoped by `organizationId` in
 * the `where` clause rather than filtered after the fact, so a row belonging to
 * another tenant is never loaded in the first place.
 */
@Injectable()
export class PrismaProcessRepository implements ProcessRepository {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    organizationId: string,
    options: { includeArchived?: boolean } = {},
  ): Promise<ProcessRecord[]> {
    const rows = await this.prisma.processConfig.findMany({
      where: {
        organizationId,
        ...(options.includeArchived ? {} : { archivedAt: null }),
      },
      orderBy: { displayName: "asc" },
      take: 500,
    });

    return rows.map(toProcessRecord);
  }

  async find(organizationId: string, idOrSlug: string): Promise<ProcessRecord | null> {
    // One query rather than "try by id, then by slug": two round-trips to answer
    // one question, and the second only runs for the slug case, which is the
    // common one from the console.
    const row = await this.prisma.processConfig.findFirst({
      where: {
        organizationId,
        OR: [{ id: idOrSlug }, { slug: idOrSlug }, { scopeKey: idOrSlug }],
      },
    });

    return row ? toProcessRecord(row) : null;
  }

  /**
   * Creates the process a connected source feeds, or returns the existing one.
   *
   * `upsert` on the natural key with an empty `update`, so a reconnect is a
   * no-op rather than a reset: whatever an operator configured on this process
   * since — an SLA target, a cost, an owner — outranks anything provisioning
   * would write, and the database arbitrates the race rather than a read-then-write.
   */
  async provisionForScope(record: ProvisionedProcess): Promise<ProcessRecord> {
    const row = await this.prisma.processConfig.upsert({
      where: {
        organizationId_scopeKey: {
          organizationId: record.organizationId,
          scopeKey: record.scopeKey,
        },
      },
      update: {},
      create: {
        id: record.id,
        organizationId: record.organizationId,
        scopeKey: record.scopeKey,
        displayName: record.displayName,
        slug: record.slug,
        description: record.description,
        detectionWindowMs: record.detectionWindowMs,
        createdAt: new Date(record.createdAt),
      },
    });

    return toProcessRecord(row);
  }

  async linkIntegration(processConfigId: string, integrationId: string): Promise<void> {
    // The join carries no payload, so a repeat link is genuinely nothing to do.
    await this.prisma.integrationProcess.upsert({
      where: { integrationId_processConfigId: { integrationId, processConfigId } },
      update: {},
      create: { integrationId, processConfigId },
    });
  }

  async listDomains(organizationId: string): Promise<string[]> {
    const rows = await this.prisma.processConfig.findMany({
      where: { organizationId, archivedAt: null, domain: { not: null } },
      select: { domain: true },
      distinct: ["domain"],
      orderBy: { domain: "asc" },
      take: 200,
    });

    return rows.flatMap((row) => (row.domain === null ? [] : [row.domain]));
  }

  async graph(
    organizationId: string,
    processConfigId: string,
  ): Promise<{ nodes: ProcessNodeRecord[]; edges: ProcessEdgeRecord[] }> {
    const [nodes, edges] = await Promise.all([
      this.prisma.processNode.findMany({
        where: { organizationId, processConfigId },
        orderBy: { nodeKey: "asc" },
      }),
      this.prisma.processEdge.findMany({
        where: { organizationId, processConfigId },
        orderBy: { edgeKey: "asc" },
      }),
    ]);

    return {
      nodes: nodes.map((row) => ({
        nodeKey: row.nodeKey,
        label: row.label,
        stage: PROCESS_STAGE_FROM_DB[row.stage] ?? "execute",
        scopeKey: row.scopeKey,
        positionX: row.positionX,
        positionY: row.positionY,
        width: row.width,
        height: row.height,
        external: row.external,
      })),
      edges: edges.map((row) => ({
        edgeKey: row.edgeKey,
        sourceNodeKey: row.sourceNodeKey,
        targetNodeKey: row.targetNodeKey,
        label: row.label,
        branchShare: row.branchShare,
      })),
    };
  }

  async listDependencies(
    organizationId: string,
    processConfigId: string,
  ): Promise<ProcessDependencyRecord[]> {
    const rows = await this.prisma.processDependency.findMany({
      where: { organizationId, processConfigId },
      orderBy: { name: "asc" },
    });

    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      kind: DEPENDENCY_KIND_FROM_DB[row.kind] ?? "internal-service",
      reference: row.reference,
    }));
  }

  async countOpenRecommendations(
    organizationId: string,
    processConfigIds: readonly string[],
  ): Promise<Map<string, number>> {
    if (processConfigIds.length === 0) return new Map();

    // One grouped query for the whole page. Counting per process would be the
    // N+1 that makes a list endpoint scale with the number of rows on it.
    const groups = await this.prisma.recommendation.groupBy({
      by: ["processConfigId"],
      where: {
        organizationId,
        processConfigId: { in: [...processConfigIds] },
        status: { in: ["PROPOSED", "UNDER_REVIEW"] },
      },
      _count: { _all: true },
    });

    const counts = new Map<string, number>();
    for (const group of groups) {
      if (group.processConfigId !== null) counts.set(group.processConfigId, group._count._all);
    }
    return counts;
  }
}

const PROCESS_STAGE_FROM_DB: Readonly<Record<string, ProcessStage>> = {
  INGEST: "ingest",
  VALIDATE: "validate",
  AUTHORIZE: "authorize",
  EXECUTE: "execute",
  SETTLE: "settle",
  NOTIFY: "notify",
  COMPLETE: "complete",
};

const DEPENDENCY_KIND_FROM_DB: Readonly<Record<string, DependencyKind>> = {
  DATABASE: "database",
  EXTERNAL_API: "external-api",
  INTERNAL_SERVICE: "internal-service",
  QUEUE: "queue",
  CACHE: "cache",
};

const ENVIRONMENT_FROM_DB: Readonly<Record<string, ProcessEnvironment>> = {
  PRODUCTION: "production",
  STAGING: "staging",
  DEVELOPMENT: "development",
};

function toProcessRecord(row: {
  id: string;
  organizationId: string;
  scopeKey: string;
  displayName: string;
  slug: string;
  description: string | null;
  domain: string | null;
  ownerUserId: string | null;
  ownerTeam: string | null;
  environment: string;
  businessImpact: number;
  slaTargetMs: number | null;
  costPerFailure: Prisma.Decimal | null;
  currency: string;
  archivedAt: Date | null;
  createdAt: Date;
}): ProcessRecord {
  return {
    id: row.id,
    organizationId: row.organizationId,
    scopeKey: row.scopeKey,
    displayName: row.displayName,
    slug: row.slug,
    description: row.description,
    domain: row.domain,
    ownerUserId: row.ownerUserId,
    ownerTeam: row.ownerTeam,
    environment: ENVIRONMENT_FROM_DB[row.environment] ?? "production",
    businessImpact: row.businessImpact,
    slaTargetMs: row.slaTargetMs,
    costPerFailure: row.costPerFailure === null ? null : Number(row.costPerFailure),
    currency: toCurrency(row.currency),
    archivedAt: row.archivedAt === null ? null : row.archivedAt.getTime(),
    createdAt: row.createdAt.getTime(),
  };
}

/**
 * Recommendations, and the decision trail they accumulate.
 *
 * The interesting method is `recordDecision`; everything else is a read.
 */
@Injectable()
export class PrismaRecommendationRepository implements RecommendationRepository {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    organizationId: string,
    filters: RecommendationFilters,
    limit: number,
  ): Promise<RecommendationRecord[]> {
    const rows = await this.prisma.recommendation.findMany({
      where: {
        organizationId,
        ...(filters.statuses?.length
          ? { status: { in: filters.statuses.map((status) => REC_STATUS_TO_DB[status]) } }
          : {}),
        ...(filters.impacts?.length
          ? { impact: { in: filters.impacts.map((level) => LEVEL_TO_DB[level]) } }
          : {}),
        ...(filters.efforts?.length
          ? { effort: { in: filters.efforts.map((level) => LEVEL_TO_DB[level]) } }
          : {}),
        ...(filters.processIds?.length ? { processConfigId: { in: filters.processIds } } : {}),
        ...(filters.search
          ? {
              // Case-insensitive across the fields an operator would search.
              // Not a full-text index yet; when the corpus justifies one, this
              // is the only place that changes.
              OR: [
                { title: { contains: filters.search, mode: "insensitive" as const } },
                { problem: { contains: filters.search, mode: "insensitive" as const } },
                { category: { contains: filters.search, mode: "insensitive" as const } },
              ],
            }
          : {}),
      },
      include: RECOMMENDATION_RELATIONS,
      orderBy: { createdAt: "desc" },
      take: clampLimit(limit),
    });

    return rows.map(toRecommendationRecord);
  }

  async find(organizationId: string, id: string): Promise<RecommendationRecord | null> {
    // `findFirst` with the tenant in the predicate rather than `findUnique` by
    // id followed by a check: a row belonging to another organization is never
    // loaded in the first place.
    const row = await this.prisma.recommendation.findFirst({
      where: { id, organizationId },
      include: RECOMMENDATION_RELATIONS,
    });

    return row ? toRecommendationRecord(row) : null;
  }

  async recordDecision(input: DecisionInput): Promise<DecisionOutcome> {
    return this.prisma.$transaction(async (tx) => {
      /**
       * The concurrency guard.
       *
       * A conditional `updateMany` — the `where` carries the states the row is
       * allowed to be in — is atomic at the row level, so of two simultaneous
       * approvals exactly one reports `count: 1`. A read-then-write would let
       * both callers pass the check and file two decisions for one approval,
       * which is precisely what an audit trail must never contain.
       *
       * An action that does not transition has nothing to race over, and the
       * guard degrades to an existence check.
       */
      if (input.nextStatus !== null) {
        const moved = await tx.recommendation.updateMany({
          where: {
            id: input.recommendationId,
            organizationId: input.organizationId,
            status: { in: input.allowedFrom.map((status) => REC_STATUS_TO_DB[status]) },
          },
          data: { status: REC_STATUS_TO_DB[input.nextStatus] },
        });

        if (moved.count === 0) {
          const current = await tx.recommendation.findFirst({
            where: { id: input.recommendationId, organizationId: input.organizationId },
            select: { status: true },
          });

          // The service has already established existence, so a missing row
          // here means it was deleted mid-request; either way nothing is
          // written and the caller is told what the state actually is.
          if (!current) return { applied: false, currentStatus: "proposed" as const };
          return { applied: false, currentStatus: REC_STATUS_FROM_DB[current.status] ?? "proposed" };
        }
      } else {
        const exists = await tx.recommendation.findFirst({
          where: { id: input.recommendationId, organizationId: input.organizationId },
          select: { id: true },
        });
        if (!exists) return { applied: false, currentStatus: "proposed" as const };
      }

      // Reached only by the caller that won the transition, so the trail gets
      // exactly one row per decision.
      await tx.recommendationDecision.create({
        data: {
          id: newDecisionId(),
          recommendationId: input.recommendationId,
          actorUserId: input.actorUserId,
          actorName: input.actorName,
          action: DECISION_ACTION_TO_DB[input.action],
          note: input.note,
          createdAt: new Date(input.at),
        },
      });

      const updated = await tx.recommendation.findFirstOrThrow({
        where: { id: input.recommendationId, organizationId: input.organizationId },
        include: RECOMMENDATION_RELATIONS,
      });

      return { applied: true, recommendation: toRecommendationRecord(updated) };
    });
  }
}

/** Decision ids are opaque; uniqueness is all that is asked of them. */
function newDecisionId(): string {
  return `dec_${Date.now().toString(36)}${randomBytes(8).toString("hex")}`;
}

const RECOMMENDATION_RELATIONS = {
  steps: { orderBy: { order: "asc" } },
  risks: true,
  projectedMetrics: true,
  decisions: { orderBy: { createdAt: "asc" } },
  evidenceSignals: { select: { signalId: true } },
  process: { select: { displayName: true } },
} as const;

const REC_STATUS_TO_DB = {
  proposed: "PROPOSED",
  "under-review": "UNDER_REVIEW",
  approved: "APPROVED",
  rejected: "REJECTED",
  implemented: "IMPLEMENTED",
} as const;

const REC_STATUS_FROM_DB: Record<string, RecommendationStatus> = invert(REC_STATUS_TO_DB);

const LEVEL_TO_DB = { low: "LOW", medium: "MEDIUM", high: "HIGH" } as const;
const LEVEL_FROM_DB: Record<string, Level> = invert(LEVEL_TO_DB);

const RISK_TO_DB = { low: "LOW", medium: "MEDIUM", high: "HIGH", critical: "CRITICAL" } as const;
const RISK_FROM_DB: Record<string, RiskLevel> = invert(RISK_TO_DB);

const DECISION_ACTION_TO_DB = {
  approved: "APPROVED",
  rejected: "REJECTED",
  "review-requested": "REVIEW_REQUESTED",
  commented: "COMMENTED",
} as const;

const DECISION_ACTION_FROM_DB: Record<string, DecisionAction> = invert(DECISION_ACTION_TO_DB);

const POLARITY_FROM_DB: Readonly<Record<string, ProjectedMetricRecord["polarity"]>> = {
  HIGHER_IS_BETTER: "higher-is-better",
  LOWER_IS_BETTER: "lower-is-better",
  NEUTRAL: "neutral",
};

type RecommendationRow = Prisma.RecommendationGetPayload<{ include: typeof RECOMMENDATION_RELATIONS }>;

function toRecommendationRecord(row: RecommendationRow): RecommendationRecord {
  return {
    id: row.id,
    organizationId: row.organizationId,
    processConfigId: row.processConfigId,
    // Empty rather than an invented label: the process may have been deleted,
    // and a placeholder like "Unknown process" reads as a real name.
    processName: row.process?.displayName ?? "",
    title: row.title,
    category: row.category,
    status: REC_STATUS_FROM_DB[row.status] ?? "proposed",
    impact: LEVEL_FROM_DB[row.impact] ?? "medium",
    effort: LEVEL_FROM_DB[row.effort] ?? "medium",
    risk: RISK_FROM_DB[row.risk] ?? "medium",
    confidence: row.confidence,
    improvementRange: [row.improvementLow, row.improvementHigh],
    problem: row.problem,
    reasoning: row.reasoning,
    proposedSolution: row.proposedSolution,
    evidenceStatements: row.evidenceStatements,
    evidenceSignalIds: row.evidenceSignals.map((link) => link.signalId),
    estimatedSavings: {
      amount: Number(row.estimatedSavings),
      currency: toCurrency(row.savingsCurrency),
    },
    linkedSimulationId: row.linkedSimulationId,
    steps: row.steps.map((step) => ({
      order: step.order,
      title: step.title,
      detail: step.detail,
      owner: step.owner,
      estimate: step.estimate,
    })),
    risks: row.risks.map((risk) => ({
      id: risk.id,
      statement: risk.statement,
      likelihood: RISK_FROM_DB[risk.likelihood] ?? "medium",
      mitigation: risk.mitigation,
    })),
    projectedMetrics: row.projectedMetrics.map((metric) => ({
      key: metric.key,
      label: metric.label,
      unit: metric.unit,
      current: metric.current,
      projected: metric.projected,
      uncertainty: metric.uncertainty,
      polarity: POLARITY_FROM_DB[metric.polarity] ?? "neutral",
    })),
    decisions: row.decisions.map((decision) => ({
      at: decision.createdAt.getTime(),
      by: decision.actorName,
      action: DECISION_ACTION_FROM_DB[decision.action] ?? "commented",
      note: decision.note,
    })),
    createdAt: row.createdAt.getTime(),
  };
}

/**
 * Simulations.
 *
 * Written whole in one transaction and never edited afterwards: a simulation is
 * a record of what the model said at a moment, and editing one would make the
 * verdict on screen stop matching the inputs that produced it. A re-run is a new
 * row.
 */
@Injectable()
export class PrismaSimulationRepository implements SimulationRepository {
  constructor(private readonly prisma: PrismaService) {}

  async list(organizationId: string, limit: number): Promise<SimulationRecord[]> {
    const rows = await this.prisma.simulation.findMany({
      where: { organizationId },
      include: SIMULATION_RELATIONS,
      orderBy: { createdAt: "desc" },
      take: clampLimit(limit),
    });

    return rows.map(toSimulationRecord);
  }

  async find(organizationId: string, id: string): Promise<SimulationRecord | null> {
    const row = await this.prisma.simulation.findFirst({
      where: { id, organizationId },
      include: SIMULATION_RELATIONS,
    });

    return row ? toSimulationRecord(row) : null;
  }

  async create(record: SimulationRecord): Promise<SimulationRecord> {
    const row = await this.prisma.simulation.create({
      data: {
        id: record.id,
        organizationId: record.organizationId,
        processConfigId: record.processConfigId,
        name: record.name,
        description: record.description,
        status: SIM_STATUS_TO_DB[record.status],
        createdByUserId: record.createdByUserId,
        createdByName: record.createdByName,
        completedAt: record.completedAt === null ? null : BigInt(Math.trunc(record.completedAt)),
        runtimeSeconds: record.runtimeSeconds,
        verdict: record.verdict,
        verdictLevel: record.verdictLevel === null ? null : VERDICT_TO_DB[record.verdictLevel],
        confidence: record.confidence,
        assumptions: record.assumptions,
        baselineSeries: record.baselineSeries,
        simulatedSeries: record.simulatedSeries,
        failureReason: record.failureReason,
        createdAt: new Date(record.createdAt),
        // Children are created in the same statement, so a simulation never
        // exists without the levers that produced it.
        levers: {
          create: record.levers.map((lever) => ({
            id: lever.id,
            kind: LEVER_KIND_TO_DB[lever.kind],
            label: lever.label,
            description: lever.description,
            value: lever.value,
            minValue: lever.minValue,
            maxValue: lever.maxValue,
            step: lever.step,
            unit: lever.unit,
            target: lever.target,
            enabled: lever.enabled,
          })),
        },
        metrics: {
          create: record.metrics.map((metric, index) => ({
            id: `${record.id}_m${index}`,
            key: metric.key,
            label: metric.label,
            unit: metric.unit,
            baseline: metric.baseline,
            simulated: metric.simulated,
            uncertainty: metric.uncertainty,
            polarity: POLARITY_TO_DB[metric.polarity],
          })),
        },
        nodeOutcomes: {
          create: record.nodeOutcomes.map((outcome, index) => ({
            id: `${record.id}_n${index}`,
            nodeKey: outcome.nodeKey,
            label: outcome.label,
            baselineLatencyMs: outcome.baselineLatencyMs,
            simulatedLatencyMs: outcome.simulatedLatencyMs,
            saturation: outcome.saturation,
            becomesBottleneck: outcome.becomesBottleneck,
          })),
        },
      },
      include: SIMULATION_RELATIONS,
    });

    return toSimulationRecord(row);
  }

  async countCreatedBetween(organizationId: string, fromMs: number, toMs: number): Promise<number> {
    return this.prisma.simulation.count({
      where: {
        organizationId,
        createdAt: { gte: new Date(fromMs), lt: new Date(toMs) },
      },
    });
  }
}

const SIMULATION_RELATIONS = {
  levers: true,
  metrics: true,
  nodeOutcomes: true,
  process: { select: { displayName: true } },
  recommendation: { select: { id: true } },
} as const;

const SIM_STATUS_TO_DB = {
  draft: "DRAFT",
  queued: "QUEUED",
  running: "RUNNING",
  complete: "COMPLETE",
  failed: "FAILED",
} as const;

const SIM_STATUS_FROM_DB: Record<string, SimulationStatus> = invert(SIM_STATUS_TO_DB);

const VERDICT_TO_DB = {
  favourable: "FAVOURABLE",
  mixed: "MIXED",
  unfavourable: "UNFAVOURABLE",
} as const;

const VERDICT_FROM_DB: Record<string, "favourable" | "mixed" | "unfavourable"> = invert(VERDICT_TO_DB);

const LEVER_KIND_TO_DB = {
  "traffic-multiplier": "TRAFFIC_MULTIPLIER",
  "disable-dependency": "DISABLE_DEPENDENCY",
  "capacity-change": "CAPACITY_CHANGE",
  "sla-target": "SLA_TARGET",
  "remove-step": "REMOVE_STEP",
  "async-queue": "ASYNC_QUEUE",
  "retry-policy": "RETRY_POLICY",
} as const;

const LEVER_KIND_FROM_DB: Record<string, ScenarioLeverKind> = invert(LEVER_KIND_TO_DB);

const POLARITY_TO_DB = {
  "higher-is-better": "HIGHER_IS_BETTER",
  "lower-is-better": "LOWER_IS_BETTER",
  neutral: "NEUTRAL",
} as const;

type SimulationRow = Prisma.SimulationGetPayload<{ include: typeof SIMULATION_RELATIONS }>;

function toSimulationRecord(row: SimulationRow): SimulationRecord {
  return {
    id: row.id,
    organizationId: row.organizationId,
    processConfigId: row.processConfigId,
    processName: row.process?.displayName ?? "",
    name: row.name,
    description: row.description,
    status: SIM_STATUS_FROM_DB[row.status] ?? "draft",
    createdByUserId: row.createdByUserId,
    createdByName: row.createdByName,
    completedAt: row.completedAt === null ? null : Number(row.completedAt),
    runtimeSeconds: row.runtimeSeconds,
    levers: row.levers.map((lever) => ({
      id: lever.id,
      kind: LEVER_KIND_FROM_DB[lever.kind] ?? "traffic-multiplier",
      label: lever.label,
      description: lever.description ?? "",
      value: lever.value,
      minValue: lever.minValue,
      maxValue: lever.maxValue,
      step: lever.step,
      unit: lever.unit,
      target: lever.target,
      enabled: lever.enabled,
    })),
    metrics: row.metrics.map((metric) => ({
      key: metric.key,
      label: metric.label,
      unit: metric.unit,
      baseline: metric.baseline,
      simulated: metric.simulated,
      uncertainty: metric.uncertainty,
      polarity: POLARITY_FROM_DB[metric.polarity] ?? "neutral",
    })),
    nodeOutcomes: row.nodeOutcomes.map((outcome) => ({
      nodeKey: outcome.nodeKey,
      label: outcome.label,
      baselineLatencyMs: outcome.baselineLatencyMs,
      simulatedLatencyMs: outcome.simulatedLatencyMs,
      saturation: outcome.saturation,
      becomesBottleneck: outcome.becomesBottleneck,
    })),
    baselineSeries: asSeries(row.baselineSeries),
    simulatedSeries: asSeries(row.simulatedSeries),
    verdict: row.verdict,
    verdictLevel: row.verdictLevel === null ? null : VERDICT_FROM_DB[row.verdictLevel] ?? null,
    confidence: row.confidence,
    assumptions: row.assumptions,
    failureReason: row.failureReason,
    linkedRecommendationId: row.recommendation?.id ?? null,
    createdAt: row.createdAt.getTime(),
  };
}

/**
 * Series come back from a JSON column, so their shape is not guaranteed by the
 * type system. Anything that does not look like a point is dropped rather than
 * passed through — a chart is better short than wrong.
 */
function asSeries(value: Prisma.JsonValue): Array<{ t: number; value: number }> {
  if (!Array.isArray(value)) return [];

  return value.flatMap((point) => {
    if (point === null || typeof point !== "object" || Array.isArray(point)) return [];
    const record = point as Record<string, unknown>;
    return typeof record["t"] === "number" && typeof record["value"] === "number"
      ? [{ t: record["t"], value: record["value"] }]
      : [];
  });
}


/**
 * Webhook signing secrets, encrypted at rest.
 *
 * These are HMAC keys, not passwords: verifying an inbound delivery requires the
 * original value, so they must be recoverable and therefore encrypted rather
 * than hashed. Storing them in plaintext means a read-only leak of one table
 * lets an attacker forge deliveries into a customer's process intelligence —
 * fabricated events, presented by us as observed fact.
 */
const SECRET_LOG = new Logger("WebhookSecretStorage");

function encryptSecret(encryptor: Encryptor, plaintext: string | null): string | null {
  return plaintext === null ? null : encryptor.encrypt(plaintext);
}

/**
 * Reads a secret written before encryption was introduced, or after.
 *
 * Values encrypted by `AesEncryptor` carry a `v1.` prefix, so anything without
 * one is a legacy plaintext row. It is returned as-is rather than failing —
 * refusing would break every webhook on the deployment that ran the upgrade —
 * and logged so the remaining rows can be found and rotated.
 */
function decryptSecret(encryptor: Encryptor, stored: string | null): string | null {
  if (stored === null) return null;

  if (!stored.startsWith("v1.")) {
    SECRET_LOG.warn("Webhook secret is stored in plaintext; rotate it to encrypt at rest.");
    return stored;
  }

  return encryptor.decrypt(stored);
}

/**
 * Integrations.
 *
 * No method here ever selects `apiKey.webhookSecret` or returns credential
 * material. The integration row references a credential by id; reading the
 * secret is the webhook guard's job and nobody else's, which keeps the number
 * of code paths that can leak one down to exactly one.
 */
@Injectable()
export class PrismaIntegrationRepository implements IntegrationRepository {
  constructor(
    private readonly prisma: PrismaService,
    // Write-only here: `create` seals the webhook secret and nothing in this
    // class ever decrypts one. See the class comment.
    @Inject(ENCRYPTOR) private readonly encryptor: Encryptor,
  ) {}

  async create(draft: IntegrationDraft): Promise<IntegrationCreation> {
    const { integration, apiKey } = draft;

    try {
      if (!apiKey) {
        const row = await this.prisma.integration.create({
          data: {
            id: integration.id,
            organizationId: integration.organizationId,
            name: integration.name,
            vendor: integration.vendor,
            category: INTEGRATION_CATEGORY_TO_DB[integration.category],
            state: INTEGRATION_STATE_TO_DB[integration.state],
            authType: INTEGRATION_AUTH_TO_DB[integration.authType],
            description: integration.description,
            externalId: integration.externalId,
            apiKeyId: null,
            settings: integration.settings as Prisma.InputJsonValue,
            connectedAt: integration.connectedAt === null ? null : new Date(integration.connectedAt),
            createdAt: new Date(integration.createdAt),
          },
          include: INTEGRATION_RELATIONS,
        });
        return { created: true, integration: toIntegrationRecord(row) };
      }

      const row = await this.prisma.$transaction(async (tx) => {
        // The credential first: the integration references it, and a failure
        // between the two must not leave an integration nothing can deliver to.
        await tx.apiKey.create({
          data: {
            id: apiKey.id,
            organizationId: apiKey.organizationId,
            name: apiKey.name,
            prefix: apiKey.prefix,
            hash: apiKey.hash,
            scopes: apiKey.scopes,
            // Encrypted at rest, like every other webhook secret this codebase
            // writes. Omitting this is what left every integration credential in
            // plaintext and logged a rotation warning on every delivery.
            webhookSecret: encryptSecret(this.encryptor, apiKey.webhookSecret),
            createdAt: new Date(apiKey.createdAt),
          },
        });

        return tx.integration.create({
          data: {
            id: integration.id,
            organizationId: integration.organizationId,
            name: integration.name,
            vendor: integration.vendor,
            category: INTEGRATION_CATEGORY_TO_DB[integration.category],
            state: INTEGRATION_STATE_TO_DB[integration.state],
            authType: INTEGRATION_AUTH_TO_DB[integration.authType],
            description: integration.description,
            externalId: integration.externalId,
            apiKeyId: apiKey.id,
            settings: integration.settings as Prisma.InputJsonValue,
            connectedAt: integration.connectedAt === null ? null : new Date(integration.connectedAt),
            createdAt: new Date(integration.createdAt),
          },
          include: INTEGRATION_RELATIONS,
        });
      });

      return { created: true, integration: toIntegrationRecord(row) };
    } catch (error) {
      // The unique index is `(organizationId, vendor, externalId)`. Letting the
      // database decide is what makes this safe when two operators connect the
      // same vendor at once; a read-then-write would race and create both.
      if (isUniqueViolationOn(error, "vendor")) return { created: false, conflict: "vendor" };
      throw error;
    }
  }

  async list(
    organizationId: string,
    filters: { states?: IntegrationState[]; categories?: IntegrationCategory[] } = {},
  ): Promise<IntegrationRecord[]> {
    const rows = await this.prisma.integration.findMany({
      where: {
        organizationId,
        ...(filters.states?.length
          ? { state: { in: filters.states.map((state) => INTEGRATION_STATE_TO_DB[state]) } }
          : {}),
        ...(filters.categories?.length
          ? { category: { in: filters.categories.map((c) => INTEGRATION_CATEGORY_TO_DB[c]) } }
          : {}),
      },
      include: INTEGRATION_RELATIONS,
      orderBy: { name: "asc" },
      take: 200,
    });

    return rows.map(toIntegrationRecord);
  }

  async find(organizationId: string, id: string): Promise<IntegrationRecord | null> {
    const row = await this.prisma.integration.findFirst({
      where: { id, organizationId },
      include: INTEGRATION_RELATIONS,
    });

    return row ? toIntegrationRecord(row) : null;
  }

  async findByVendorExternalId(
    vendor: string,
    externalId: string,
  ): Promise<IntegrationRecord | null> {
    return runWithRls({ bypass: true }, async () => {
      const live = await this.prisma.integration.findFirst({
        where: { vendor, externalId, state: { in: ["CONNECTED", "DEGRADED"] } },
        include: INTEGRATION_RELATIONS,
      });
      if (live) return toIntegrationRecord(live);

      const row = await this.prisma.integration.findFirst({
        where: { vendor, externalId },
        include: INTEGRATION_RELATIONS,
      });
      return row ? toIntegrationRecord(row) : null;
    });
  }

  async setState(
    organizationId: string,
    id: string,
    state: IntegrationState,
    at: number,
  ): Promise<IntegrationRecord | null> {
    // Scoped in the `where` rather than checked afterwards, so a foreign id
    // updates nothing at all rather than being loaded and then rejected.
    const moved = await this.prisma.integration.updateMany({
      where: { id, organizationId },
      data: {
        state: INTEGRATION_STATE_TO_DB[state],
        // The two timestamps are set from the transition rather than left to
        // the caller, so they cannot disagree with the state they describe.
        ...(state === "connected" ? { connectedAt: new Date(at), disconnectedAt: null } : {}),
        ...(state === "disconnected" ? { disconnectedAt: new Date(at) } : {}),
      },
    });

    if (moved.count === 0) return null;
    return this.find(organizationId, id);
  }

  /**
   * Records that a delivery arrived, without ever moving the mark backwards.
   *
   * The monotonic guard is in the predicate rather than a read-then-write, so
   * two deliveries racing cannot interleave into the older one winning. Not
   * scoped by organization on purpose: the id comes from the credential the
   * webhook guard already authenticated, and requiring the caller to re-assert
   * tenancy it just proved would be ceremony, not safety.
   */
  async touchLastEvent(integrationId: string, at: number): Promise<void> {
    await this.prisma.integration.updateMany({
      where: {
        id: integrationId,
        OR: [{ lastEventAt: null }, { lastEventAt: { lt: BigInt(at) } }],
      },
      data: { lastEventAt: BigInt(at) },
    });
  }

  async listForOutboundWork(): Promise<IntegrationRecord[]> {
    const rows = await runWithRls({ bypass: true }, () => this.prisma.integration.findMany({
      where: { state: { in: ["CONNECTED", "DEGRADED"] } },
      include: INTEGRATION_RELATIONS,
      orderBy: { updatedAt: "asc" },
      take: 500,
    }));

    return rows.map(toIntegrationRecord);
  }

  async update(
    organizationId: string,
    id: string,
    patch: { name?: string; settings?: Record<string, unknown>; externalId?: string },
  ): Promise<IntegrationRecord | null> {
    // Scoped in the `where` for the same reason `setState` is: a foreign id
    // updates nothing rather than being loaded and then rejected.
    const changed = await this.prisma.integration.updateMany({
      where: { id, organizationId },
      data: {
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.externalId !== undefined ? { externalId: patch.externalId } : {}),
        // Replaced, not merged — see the port. `state`, `connectedAt` and
        // `disconnectedAt` are deliberately absent: the lifecycle owns those.
        ...(patch.settings !== undefined
          ? { settings: patch.settings as Prisma.InputJsonValue }
          : {}),
      },
    });

    if (changed.count === 0) return null;
    return this.find(organizationId, id);
  }

  async remove(organizationId: string, id: string, at: number): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const integration = await tx.integration.findFirst({
        where: { id, organizationId },
        select: { id: true, apiKeyId: true },
      });

      if (!integration) return false;

      // Revoked, not deleted: audit rows name this credential, and deleting it
      // would leave them pointing at nothing. Revocation also stops it
      // authenticating immediately, which is the part that matters.
      if (integration.apiKeyId !== null) {
        await tx.apiKey.update({
          where: { id: integration.apiKeyId },
          data: { revokedAt: new Date(at) },
        });
      }

      await tx.integration.delete({ where: { id: integration.id } });
      return true;
    });
  }
}

/**
 * Provider tokens.
 *
 * The one class in this file that both writes and reads secret material, which is
 * why it is its own class: the surface that can decrypt a provider token is one
 * file, three methods, and nothing else.
 */
@Injectable()
export class PrismaIntegrationCredentialRepository implements IntegrationCredentialRepository {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ENCRYPTOR) private readonly encryptor: Encryptor,
  ) {}

  async save(integrationId: string, draft: IntegrationCredentialDraft, at: number): Promise<void> {
    const data = {
      accessToken: this.encryptor.encrypt(draft.accessToken),
      refreshToken: encryptSecret(this.encryptor, draft.refreshToken),
      expiresAt: draft.expiresAt === null ? null : new Date(draft.expiresAt),
      scopes: draft.scopes,
    };

    // Upsert rather than create: re-authorizing an integration replaces the
    // token it holds instead of failing on the unique index.
    await this.prisma.integrationCredential.upsert({
      where: { integrationId },
      create: { id: `icr_${integrationId}`, integrationId, createdAt: new Date(at), ...data },
      update: data,
    });
  }

  async read(integrationId: string): Promise<IntegrationCredentialRecord | null> {
    const row = await this.prisma.integrationCredential.findUnique({ where: { integrationId } });
    if (!row) return null;

    return {
      integrationId: row.integrationId,
      accessToken: this.encryptor.decrypt(row.accessToken),
      refreshToken: decryptSecret(this.encryptor, row.refreshToken),
      expiresAt: row.expiresAt === null ? null : row.expiresAt.getTime(),
      scopes: row.scopes,
    };
  }

  async rotateWebhookSecret(
    organizationId: string,
    integrationId: string,
    secret: string,
    previousExpiresAt: number,
  ): Promise<string | null> {
    // Scoped by organization in the same query, so a foreign id rotates nothing.
    const integration = await this.prisma.integration.findFirst({
      where: { id: integrationId, organizationId },
      select: {
        apiKey: {
          select: { id: true, prefix: true, webhookSecret: true },
        },
      },
    });

    if (!integration?.apiKey) return null;

    await this.prisma.apiKey.update({
      where: { id: integration.apiKey.id },
      data: {
        // Already ciphertext — copy, do not re-encrypt, or decrypt-then-encrypt
        // would rotate the nonce for no reason and force a decrypt of a value
        // this method exists specifically to avoid reading.
        webhookSecretPrevious: integration.apiKey.webhookSecret,
        webhookSecretPreviousExpiresAt:
          integration.apiKey.webhookSecret === null ? null : new Date(previousExpiresAt),
        webhookSecret: this.encryptor.encrypt(secret),
      },
    });

    return integration.apiKey.prefix;
  }

  async listRefreshable(beforeMs: number): Promise<
    Array<IntegrationCredentialRecord & { organizationId: string; vendor: string }>
  > {
    const rows = await runWithRls({ bypass: true }, () =>
      this.prisma.integrationCredential.findMany({
        where: {
          refreshToken: { not: null },
          OR: [{ expiresAt: null }, { expiresAt: { lte: new Date(beforeMs) } }],
          integration: { state: { in: ["CONNECTED", "DEGRADED"] } },
        },
        include: { integration: { select: { organizationId: true, vendor: true } } },
        take: 200,
      }),
    );

    return rows.flatMap((row) => {
      if (row.refreshToken === null) return [];
      return [
        {
          integrationId: row.integrationId,
          accessToken: this.encryptor.decrypt(row.accessToken),
          refreshToken: decryptSecret(this.encryptor, row.refreshToken),
          expiresAt: row.expiresAt === null ? null : row.expiresAt.getTime(),
          scopes: row.scopes,
          organizationId: row.integration.organizationId,
          vendor: row.integration.vendor,
        },
      ];
    });
  }
}

const INTEGRATION_RELATIONS = {
  processes: { select: { processConfigId: true } },
} as const;

const INTEGRATION_STATE_TO_DB = {
  connected: "CONNECTED",
  degraded: "DEGRADED",
  error: "ERROR",
  disconnected: "DISCONNECTED",
} as const;

const INTEGRATION_STATE_FROM_DB: Record<string, IntegrationState> = invert(INTEGRATION_STATE_TO_DB);

const INTEGRATION_AUTH_TO_DB = {
  oauth: "OAUTH",
  github_app: "GITHUB_APP",
  api_key: "API_KEY",
  connection: "CONNECTION",
  webhook_handover: "WEBHOOK_HANDOVER",
} as const;

const INTEGRATION_AUTH_FROM_DB: Record<string, IntegrationAuthType> =
  invert(INTEGRATION_AUTH_TO_DB);

const INTEGRATION_CATEGORY_TO_DB = {
  development: "DEVELOPMENT",
  communication: "COMMUNICATION",
  payments: "PAYMENTS",
  databases: "DATABASES",
  cloud: "CLOUD",
  productivity: "PRODUCTIVITY",
} as const;

const INTEGRATION_CATEGORY_FROM_DB: Record<string, IntegrationCategory> =
  invert(INTEGRATION_CATEGORY_TO_DB);

type IntegrationRow = Prisma.IntegrationGetPayload<{ include: typeof INTEGRATION_RELATIONS }>;

function toIntegrationRecord(row: IntegrationRow): IntegrationRecord {
  return {
    id: row.id,
    organizationId: row.organizationId,
    name: row.name,
    vendor: row.vendor,
    category: INTEGRATION_CATEGORY_FROM_DB[row.category] ?? "development",
    state: INTEGRATION_STATE_FROM_DB[row.state] ?? "disconnected",
    authType: INTEGRATION_AUTH_FROM_DB[row.authType] ?? "webhook_handover",
    description: row.description,
    externalId: row.externalId,
    apiKeyId: row.apiKeyId,
    settings: asSettings(row.settings),
    connectedAt: row.connectedAt?.getTime() ?? null,
    lastEventAt: row.lastEventAt === null ? null : Number(row.lastEventAt),
    disconnectedAt: row.disconnectedAt?.getTime() ?? null,
    mappedProcessIds: row.processes.map((link) => link.processConfigId),
    createdAt: row.createdAt.getTime(),
  };
}

/** `settings` is a JSON column, so its shape is not guaranteed by the type system. */
function asSettings(value: Prisma.JsonValue): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

const INTEGRATION_SYNC_KIND_TO_DB = {
  initial: "INITIAL",
  incremental: "INCREMENTAL",
} as const;

const INTEGRATION_SYNC_KIND_FROM_DB: Record<string, IntegrationSyncKind> = invert(
  INTEGRATION_SYNC_KIND_TO_DB,
);

const INTEGRATION_SYNC_STATUS_TO_DB = {
  pending: "PENDING",
  running: "RUNNING",
  succeeded: "SUCCEEDED",
  failed: "FAILED",
} as const;

const INTEGRATION_SYNC_STATUS_FROM_DB: Record<string, IntegrationSyncStatus> = invert(
  INTEGRATION_SYNC_STATUS_TO_DB,
);

@Injectable()
export class PrismaIntegrationResourceRepository implements IntegrationResourceRepository {
  constructor(private readonly prisma: PrismaService) {}

  async list(organizationId: string, integrationId: string): Promise<IntegrationResourceRecord[]> {
    const rows = await this.prisma.integrationResource.findMany({
      where: { organizationId, integrationId },
      orderBy: { name: "asc" },
    });
    return rows.map(toResourceRecord);
  }

  async listSelected(
    organizationId: string,
    integrationId: string,
  ): Promise<IntegrationResourceRecord[]> {
    const rows = await this.prisma.integrationResource.findMany({
      where: { organizationId, integrationId, selected: true },
      orderBy: { name: "asc" },
    });
    return rows.map(toResourceRecord);
  }

  async upsert(record: IntegrationResourceRecord): Promise<IntegrationResourceRecord> {
    const row = await this.prisma.integrationResource.upsert({
      where: {
        integrationId_externalId: {
          integrationId: record.integrationId,
          externalId: record.externalId,
        },
      },
      create: {
        id: record.id,
        organizationId: record.organizationId,
        integrationId: record.integrationId,
        externalId: record.externalId,
        resourceType: record.resourceType,
        name: record.name,
        selected: record.selected,
        metadata: record.metadata as Prisma.InputJsonValue,
        createdAt: new Date(record.createdAt),
      },
      update: {
        name: record.name,
        resourceType: record.resourceType,
        selected: record.selected,
        metadata: record.metadata as Prisma.InputJsonValue,
      },
    });
    return toResourceRecord(row);
  }
}

function toResourceRecord(row: {
  id: string;
  organizationId: string;
  integrationId: string;
  externalId: string;
  resourceType: string;
  name: string;
  selected: boolean;
  metadata: Prisma.JsonValue;
  createdAt: Date;
}): IntegrationResourceRecord {
  return {
    id: row.id,
    organizationId: row.organizationId,
    integrationId: row.integrationId,
    externalId: row.externalId,
    resourceType: row.resourceType,
    name: row.name,
    selected: row.selected,
    metadata: asSettings(row.metadata),
    createdAt: row.createdAt.getTime(),
  };
}

@Injectable()
export class PrismaIntegrationSyncRepository implements IntegrationSyncRepository {
  constructor(private readonly prisma: PrismaService) {}

  async create(
    record: Omit<
      IntegrationSyncRecord,
      "status" | "startedAt" | "completedAt" | "recordsProcessed" | "recordsFailed" | "error"
    > & { status?: IntegrationSyncStatus },
  ): Promise<IntegrationSyncRecord> {
    const row = await this.prisma.integrationSync.create({
      data: {
        id: record.id,
        organizationId: record.organizationId,
        integrationId: record.integrationId,
        kind: INTEGRATION_SYNC_KIND_TO_DB[record.kind],
        status: INTEGRATION_SYNC_STATUS_TO_DB[record.status ?? "pending"],
        cursor: record.cursor,
        createdAt: new Date(record.createdAt),
      },
    });
    return toSyncRecord(row);
  }

  async list(organizationId: string, integrationId: string): Promise<IntegrationSyncRecord[]> {
    const rows = await this.prisma.integrationSync.findMany({
      where: { organizationId, integrationId },
      orderBy: { createdAt: "desc" },
      take: 50,
    });
    return rows.map(toSyncRecord);
  }

  async find(organizationId: string, id: string): Promise<IntegrationSyncRecord | null> {
    const row = await this.prisma.integrationSync.findFirst({ where: { id, organizationId } });
    return row ? toSyncRecord(row) : null;
  }

  async listPending(limit: number): Promise<IntegrationSyncRecord[]> {
    const rows = await runWithRls({ bypass: true }, () =>
      this.prisma.integrationSync.findMany({
        where: { status: "PENDING" },
        orderBy: { createdAt: "asc" },
        take: limit,
      }),
    );
    return rows.map(toSyncRecord);
  }

  async latestSucceeded(
    organizationId: string,
    integrationId: string,
    kind: IntegrationSyncKind,
  ): Promise<IntegrationSyncRecord | null> {
    const row = await this.prisma.integrationSync.findFirst({
      where: {
        organizationId,
        integrationId,
        kind: INTEGRATION_SYNC_KIND_TO_DB[kind],
        status: "SUCCEEDED",
      },
      orderBy: { completedAt: "desc" },
    });
    return row ? toSyncRecord(row) : null;
  }

  async markRunning(
    organizationId: string,
    id: string,
    at: number,
  ): Promise<IntegrationSyncRecord | null> {
    const moved = await this.prisma.integrationSync.updateMany({
      where: { id, organizationId, status: "PENDING" },
      data: { status: "RUNNING", startedAt: new Date(at) },
    });
    if (moved.count === 0) return null;
    return this.find(organizationId, id);
  }

  async complete(
    organizationId: string,
    id: string,
    at: number,
    result: {
      status: "succeeded" | "failed";
      cursor: string | null;
      recordsProcessed: number;
      recordsFailed: number;
      error: string | null;
    },
  ): Promise<IntegrationSyncRecord | null> {
    const moved = await this.prisma.integrationSync.updateMany({
      where: { id, organizationId },
      data: {
        status: INTEGRATION_SYNC_STATUS_TO_DB[result.status],
        cursor: result.cursor,
        recordsProcessed: result.recordsProcessed,
        recordsFailed: result.recordsFailed,
        error: result.error,
        completedAt: new Date(at),
      },
    });
    if (moved.count === 0) return null;
    return this.find(organizationId, id);
  }
}

function toSyncRecord(row: {
  id: string;
  organizationId: string;
  integrationId: string;
  kind: string;
  status: string;
  cursor: string | null;
  startedAt: Date | null;
  completedAt: Date | null;
  recordsProcessed: number;
  recordsFailed: number;
  error: string | null;
  createdAt: Date;
}): IntegrationSyncRecord {
  return {
    id: row.id,
    organizationId: row.organizationId,
    integrationId: row.integrationId,
    kind: INTEGRATION_SYNC_KIND_FROM_DB[row.kind] ?? "incremental",
    status: INTEGRATION_SYNC_STATUS_FROM_DB[row.status] ?? "pending",
    cursor: row.cursor,
    startedAt: row.startedAt?.getTime() ?? null,
    completedAt: row.completedAt?.getTime() ?? null,
    recordsProcessed: row.recordsProcessed,
    recordsFailed: row.recordsFailed,
    error: row.error,
    createdAt: row.createdAt.getTime(),
  };
}


/**
 * One audit row, in domain terms.
 *
 * Shared by `list` and `page` so the two can never disagree about what a row
 * means — a listing that decoded `status` differently from a page of the same
 * table would be a subtle way to make the trail lie.
 */
function toAuditEntry(row: {
  id: string;
  organizationId: string | null;
  actorUserId: string | null;
  actorApiKeyId: string | null;
  actorEmail: string | null;
  actorName: string;
  action: string;
  resourceType: string;
  resourceId: string | null;
  status: string;
  ip: string | null;
  userAgent: string | null;
  requestId: string | null;
  metadata: Prisma.JsonValue;
  occurredAt: bigint;
}): AuditEntry {
  return {
    id: row.id,
    organizationId: row.organizationId,
    actorUserId: row.actorUserId,
    actorApiKeyId: row.actorApiKeyId,
    actorEmail: row.actorEmail,
    actorName: row.actorName,
    action: row.action,
    resourceType: row.resourceType,
    resourceId: row.resourceId,
    status: AUDIT_STATUS_FROM_DB[row.status] ?? "failure",
    ip: row.ip,
    userAgent: row.userAgent,
    requestId: row.requestId,
    metadata: (row.metadata ?? {}) as Record<string, string>,
    occurredAt: Number(row.occurredAt),
  };
}

const AUDIT_STATUS_FROM_DB: Record<string, AuditEntry["status"]> = invert(AUDIT_STATUS_TO_DB);

/**
 * Outbound webhook targets.
 *
 * `secret` is never selected. It is the HMAC key we sign deliveries with, and
 * the only code that needs it is the delivery worker — a management listing has
 * no use for it, and a column that is never read cannot be leaked by a response
 * shape somebody widens later.
 */
@Injectable()
export class PrismaWebhookRepository implements WebhookRepository {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ENCRYPTOR) private readonly encryptor: Encryptor,
  ) {}

  async listForOrganization(organizationId: string): Promise<WebhookRecord[]> {
    const rows = await this.prisma.webhookEndpoint.findMany({
      where: { organizationId },
      select: WEBHOOK_LISTING_FIELDS,
      orderBy: { createdAt: "desc" },
      take: 200,
    });

    return rows.map((row) => ({
      id: row.id,
      organizationId: row.organizationId,
      name: row.name,
      format: WEBHOOK_FORMAT_FROM_DB[row.format] ?? "generic",
      url: row.url,
      events: row.events,
      state: WEBHOOK_STATE_FROM_DB[row.state] ?? "active",
      lastDeliveryAt: row.lastDeliveryAt === null ? null : Number(row.lastDeliveryAt),
      deliverySuccess: row.deliverySuccess,
      deliveryFailure: row.deliveryFailure,
      createdAt: row.createdAt.getTime(),
    }));
  }

  async create(webhook: NewWebhook): Promise<WebhookRecord> {
    const row = await this.prisma.webhookEndpoint.create({
      data: {
        id: webhook.id,
        organizationId: webhook.organizationId,
        name: webhook.name,
        url: webhook.url,
        format: WEBHOOK_FORMAT_TO_DB[webhook.format],
        events: webhook.events,
        // Encrypted at rest. Listing never selects this column; only
        // `listDeliverable` decrypts it, for the dispatcher.
        secret: encryptSecret(this.encryptor, webhook.secret) ?? "",
        createdAt: new Date(webhook.createdAt),
      },
      select: WEBHOOK_LISTING_FIELDS,
    });

    return toWebhookRecord(row);
  }

  async update(
    organizationId: string,
    id: string,
    patch: {
      name?: string;
      url?: string;
      format?: WebhookFormat;
      events?: string[];
      state?: WebhookState;
    },
  ): Promise<WebhookRecord | null> {
    const changed = await this.prisma.webhookEndpoint.updateMany({
      where: { id, organizationId },
      data: {
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.url !== undefined ? { url: patch.url } : {}),
        ...(patch.format !== undefined ? { format: WEBHOOK_FORMAT_TO_DB[patch.format] } : {}),
        ...(patch.events !== undefined ? { events: patch.events } : {}),
        // Re-enabling clears the failure streak, so a fixed endpoint is not one
        // more failure away from being switched off again.
        ...(patch.state !== undefined
          ? { state: WEBHOOK_STATE_TO_DB[patch.state], consecutiveFailures: 0 }
          : {}),
      },
    });

    if (changed.count === 0) return null;

    const row = await this.prisma.webhookEndpoint.findUnique({
      where: { id },
      select: WEBHOOK_LISTING_FIELDS,
    });

    return row ? toWebhookRecord(row) : null;
  }

  async remove(organizationId: string, id: string): Promise<boolean> {
    const removed = await this.prisma.webhookEndpoint.deleteMany({ where: { id, organizationId } });
    return removed.count > 0;
  }

  async listDeliverable(organizationId: string, eventType: string): Promise<DeliverableWebhook[]> {
    const rows = await this.prisma.webhookEndpoint.findMany({
      // A paused or failing destination is not delivered to. `has` rather than a
      // fetch-and-filter so an endpoint subscribed to nothing costs no bytes.
      where: { organizationId, state: "ACTIVE", events: { has: eventType } },
      select: { id: true, url: true, format: true, secret: true },
      take: 50,
    });

    return rows.map((row) => ({
      id: row.id,
      url: row.url,
      format: WEBHOOK_FORMAT_FROM_DB[row.format] ?? "generic",
      secret: decryptSecret(this.encryptor, row.secret) ?? "",
    }));
  }

  async recordDelivery(id: string, outcome: "success" | "failure", at: number): Promise<void> {
    if (outcome === "success") {
      await this.prisma.webhookEndpoint.updateMany({
        where: { id },
        data: {
          deliverySuccess: { increment: 1 },
          lastDeliveryAt: BigInt(at),
          consecutiveFailures: 0,
        },
      });
      return;
    }

    const row = await this.prisma.webhookEndpoint.update({
      where: { id },
      data: {
        deliveryFailure: { increment: 1 },
        lastDeliveryAt: BigInt(at),
        consecutiveFailures: { increment: 1 },
      },
      select: { consecutiveFailures: true },
    });

    // Switched off rather than retried forever: an endpoint that has refused
    // this many times in a row is not coming back on its own, and every further
    // attempt is latency spent on the worker for nothing.
    if (row.consecutiveFailures >= WEBHOOK_FAILURE_LIMIT) {
      await this.prisma.webhookEndpoint.updateMany({
        where: { id },
        data: { state: "FAILING" },
      });
    }
  }
}

const WEBHOOK_STATE_TO_DB = {
  active: "ACTIVE",
  paused: "PAUSED",
  failing: "FAILING",
} as const satisfies Record<WebhookState, string>;

const WEBHOOK_STATE_FROM_DB: Record<string, WebhookState> = invert(WEBHOOK_STATE_TO_DB);

const WEBHOOK_FORMAT_TO_DB = {
  generic: "GENERIC",
  slack: "SLACK",
  teams: "TEAMS",
} as const satisfies Record<WebhookFormat, string>;

const WEBHOOK_FORMAT_FROM_DB: Record<string, WebhookFormat> = invert(WEBHOOK_FORMAT_TO_DB);

/**
 * Consecutive failures before a destination is switched off.
 *
 * Five: enough to ride out a deploy or a brief outage at the far end, few enough
 * that a genuinely dead endpoint stops costing the worker a request per signal.
 */
const WEBHOOK_FAILURE_LIMIT = 5;

/**
 * What a listing may select.
 *
 * `secret` is absent by construction rather than by discipline — a column that
 * is never in the projection cannot escape through a response shape somebody
 * widens later. Only `listDeliverable` names it, and only the dispatcher calls that.
 */
const WEBHOOK_LISTING_FIELDS = {
  id: true,
  organizationId: true,
  name: true,
  url: true,
  format: true,
  events: true,
  state: true,
  lastDeliveryAt: true,
  deliverySuccess: true,
  deliveryFailure: true,
  createdAt: true,
} as const;

function toWebhookRecord(row: {
  id: string;
  organizationId: string;
  name: string;
  url: string;
  format: string;
  events: string[];
  state: string;
  lastDeliveryAt: bigint | null;
  deliverySuccess: number;
  deliveryFailure: number;
  createdAt: Date;
}): WebhookRecord {
  return {
    id: row.id,
    organizationId: row.organizationId,
    name: row.name,
    format: WEBHOOK_FORMAT_FROM_DB[row.format] ?? "generic",
    url: row.url,
    events: row.events,
    state: WEBHOOK_STATE_FROM_DB[row.state] ?? "active",
    lastDeliveryAt: row.lastDeliveryAt === null ? null : Number(row.lastDeliveryAt),
    deliverySuccess: row.deliverySuccess,
    deliveryFailure: row.deliveryFailure,
    createdAt: row.createdAt.getTime(),
  };
}

/**
 * In-app notifications.
 *
 * A person sees notifications addressed to them plus those addressed to the
 * whole tenant, which is why every query carries `OR [userId, null]`. Writing it
 * as a filter on the row rather than as two queries keeps the "can this person
 * see it" rule in one place — including on the write paths, where getting it
 * wrong would let one member mark another's notification read.
 */
@Injectable()
export class PrismaNotificationRepository implements NotificationRepository {
  constructor(private readonly prisma: PrismaService) {}

  async create(record: NotificationRecord): Promise<void> {
    await this.prisma.notification.create({
      data: {
        id: record.id,
        organizationId: record.organizationId,
        userId: record.userId,
        kind: NOTIFICATION_KIND_TO_DB[record.kind],
        title: record.title,
        body: record.body,
        href: record.href,
        readAt: record.readAt === null ? null : new Date(record.readAt),
        createdAt: new Date(record.createdAt),
      },
    });
  }

  async listForUser(
    organizationId: string,
    userId: string,
    limit: number,
  ): Promise<NotificationRecord[]> {
    const rows = await this.prisma.notification.findMany({
      where: visibleTo(organizationId, userId),
      orderBy: { createdAt: "desc" },
      take: clampLimit(limit),
    });

    return rows.map(toNotificationRecord);
  }

  async markRead(
    organizationId: string,
    userId: string,
    id: string,
    at: number,
  ): Promise<boolean> {
    // The visibility predicate is part of the update, so a notification
    // belonging to another member is not found and nothing is written.
    const updated = await this.prisma.notification.updateMany({
      where: { id, ...visibleTo(organizationId, userId), readAt: null },
      data: { readAt: new Date(at) },
    });

    if (updated.count > 0) return true;

    // Already read counts as success — marking twice is not an error, and
    // reporting one as a miss would make the console show a stale badge.
    const existing = await this.prisma.notification.count({
      where: { id, ...visibleTo(organizationId, userId) },
    });

    return existing > 0;
  }

  async markAllRead(organizationId: string, userId: string, at: number): Promise<number> {
    const updated = await this.prisma.notification.updateMany({
      where: { ...visibleTo(organizationId, userId), readAt: null },
      data: { readAt: new Date(at) },
    });

    return updated.count;
  }
}

/** Addressed to this person, or to the whole tenant. */
function visibleTo(organizationId: string, userId: string) {
  return { organizationId, OR: [{ userId }, { userId: null }] };
}

const NOTIFICATION_KIND_TO_DB = {
  "critical-signal": "CRITICAL_SIGNAL",
  recommendation: "RECOMMENDATION",
  "simulation-complete": "SIMULATION_COMPLETE",
  "integration-failure": "INTEGRATION_FAILURE",
  "sla-risk": "SLA_RISK",
  "system-alert": "SYSTEM_ALERT",
} as const satisfies Record<NotificationKind, string>;

const NOTIFICATION_KIND_FROM_DB: Record<string, NotificationKind> = invert(NOTIFICATION_KIND_TO_DB);

function toNotificationRecord(row: {
  id: string;
  organizationId: string;
  userId: string | null;
  kind: string;
  title: string;
  body: string;
  href: string;
  readAt: Date | null;
  createdAt: Date;
}): NotificationRecord {
  return {
    id: row.id,
    organizationId: row.organizationId,
    userId: row.userId,
    kind: NOTIFICATION_KIND_FROM_DB[row.kind] ?? "system-alert",
    title: row.title,
    body: row.body,
    href: row.href,
    readAt: row.readAt?.getTime() ?? null,
    createdAt: row.createdAt.getTime(),
  };
}

/** Password reset links. Only digests are stored; see the model comment. */
@Injectable()
export class PrismaPasswordResetRepository implements PasswordResetRepository {
  constructor(private readonly prisma: PrismaService) {}

  async create(record: PasswordResetRecord): Promise<void> {
    await this.prisma.passwordResetToken.create({
      data: {
        id: record.id,
        userId: record.userId,
        tokenHash: record.tokenHash,
        email: record.email,
        createdAt: new Date(record.createdAt),
        expiresAt: new Date(record.expiresAt),
        requestedIp: record.requestedIp,
      },
    });
  }

  async findByTokenHash(tokenHash: string): Promise<PasswordResetRecord | null> {
    const row = await this.prisma.passwordResetToken.findUnique({ where: { tokenHash } });
    if (!row) return null;

    return {
      id: row.id,
      userId: row.userId,
      tokenHash: row.tokenHash,
      email: row.email,
      createdAt: row.createdAt.getTime(),
      expiresAt: row.expiresAt.getTime(),
      consumedAt: row.consumedAt?.getTime() ?? null,
      requestedIp: row.requestedIp,
    };
  }

  async consume(input: {
    id: string;
    userId: string;
    passwordHash: string;
    at: number;
  }): Promise<void> {
    // Sessions belong to every organization this person can open. Name them
    // before the revoke, or row-level security hides the rows.
    await runWithRls({ userId: input.userId }, () => this.prisma.$transaction([
      // Conditional on still being unconsumed, so two redemptions of the same
      // link cannot both proceed.
      this.prisma.passwordResetToken.updateMany({
        where: { id: input.id, consumedAt: null },
        data: { consumedAt: new Date(input.at) },
      }),
      this.prisma.user.update({
        where: { id: input.userId },
        data: { passwordHash: input.passwordHash },
      }),
      // Every session, not just other ones. Whoever forced the reset may be
      // holding a live session right now, and that is usually the reason a
      // reset is happening at all.
      this.prisma.session.updateMany({
        where: { userId: input.userId, revokedAt: null },
        data: { revokedAt: new Date(input.at) },
      }),
    ]));
  }

  async invalidateOutstanding(userId: string, at: number): Promise<void> {
    await this.prisma.passwordResetToken.updateMany({
      where: { userId, consumedAt: null },
      data: { consumedAt: new Date(at) },
    });
  }
}

@Injectable()
export class PrismaMfaChallengeRepository implements MfaChallengeRepository {
  constructor(private readonly prisma: PrismaService) {}

  async create(record: MfaChallengeRecord): Promise<void> {
    await this.prisma.mfaChallenge.create({
      data: {
        id: record.id,
        userId: record.userId,
        organizationId: record.organizationId,
        tokenHash: record.tokenHash,
        purpose: record.purpose,
        createdAt: new Date(record.createdAt),
        expiresAt: new Date(record.expiresAt),
        requestedIp: record.requestedIp,
      },
    });
  }

  async findByTokenHash(tokenHash: string): Promise<MfaChallengeRecord | null> {
    const row = await this.prisma.mfaChallenge.findUnique({ where: { tokenHash } });
    if (!row) return null;
    return {
      id: row.id,
      userId: row.userId,
      organizationId: row.organizationId,
      tokenHash: row.tokenHash,
      purpose: row.purpose as MfaChallengePurpose,
      createdAt: row.createdAt.getTime(),
      expiresAt: row.expiresAt.getTime(),
      consumedAt: row.consumedAt?.getTime() ?? null,
      requestedIp: row.requestedIp,
    };
  }

  async consume(id: string, at: number): Promise<void> {
    await this.prisma.mfaChallenge.updateMany({
      where: { id, consumedAt: null },
      data: { consumedAt: new Date(at) },
    });
  }

  async invalidateOutstanding(userId: string, at: number): Promise<void> {
    await this.prisma.mfaChallenge.updateMany({
      where: { userId, consumedAt: null },
      data: { consumedAt: new Date(at) },
    });
  }
}

@Injectable()
export class PrismaMfaBackupCodeRepository implements MfaBackupCodeRepository {
  constructor(private readonly prisma: PrismaService) {}

  async replaceUnused(
    userId: string,
    codes: Array<{ id: string; codeHash: string; createdAt: number }>,
  ): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.mfaBackupCode.deleteMany({ where: { userId, consumedAt: null } }),
      this.prisma.mfaBackupCode.createMany({
        data: codes.map((code) => ({
          id: code.id,
          userId,
          codeHash: code.codeHash,
          createdAt: new Date(code.createdAt),
        })),
      }),
    ]);
  }

  async consume(userId: string, codeHash: string, at: number): Promise<boolean> {
    const result = await this.prisma.mfaBackupCode.updateMany({
      where: { userId, codeHash, consumedAt: null },
      data: { consumedAt: new Date(at) },
    });
    return result.count > 0;
  }

  async deleteAll(userId: string): Promise<void> {
    await this.prisma.mfaBackupCode.deleteMany({ where: { userId } });
  }
}

/** External identities linked to accounts. The join is the provider's id, never the email. */
@Injectable()
export class PrismaFederatedAccountRepository implements FederatedAccountRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findByProviderAccount(
    provider: FederatedProvider,
    providerAccountId: string,
  ): Promise<FederatedAccountRecord | null> {
    const row = await this.prisma.federatedAccount.findUnique({
      where: {
        provider_providerAccountId: {
          provider: FEDERATED_PROVIDER_TO_DB[provider],
          providerAccountId,
        },
      },
    });

    return row ? toFederatedAccountRecord(row) : null;
  }

  async listForUser(userId: string): Promise<FederatedAccountRecord[]> {
    const rows = await this.prisma.federatedAccount.findMany({ where: { userId } });
    return rows.map(toFederatedAccountRecord);
  }

  async link(record: FederatedAccountRecord): Promise<FederatedAccountRecord> {
    const row = await this.prisma.federatedAccount.create({
      data: {
        id: record.id,
        userId: record.userId,
        provider: FEDERATED_PROVIDER_TO_DB[record.provider],
        providerAccountId: record.providerAccountId,
        email: record.email,
        emailVerified: record.emailVerified,
        createdAt: new Date(record.createdAt),
        lastLoginAt: record.lastLoginAt === null ? null : new Date(record.lastLoginAt),
      },
    });

    return toFederatedAccountRecord(row);
  }

  async touchLastLogin(id: string, at: number): Promise<void> {
    await this.prisma.federatedAccount.update({
      where: { id },
      data: { lastLoginAt: new Date(at) },
    });
  }
}

const FEDERATED_PROVIDER_TO_DB = { google: "GOOGLE", github: "GITHUB" } as const;
const FEDERATED_PROVIDER_FROM_DB: Record<string, FederatedProvider> = invert(FEDERATED_PROVIDER_TO_DB);

function toFederatedAccountRecord(row: {
  id: string;
  userId: string;
  provider: string;
  providerAccountId: string;
  email: string;
  emailVerified: boolean;
  createdAt: Date;
  lastLoginAt: Date | null;
}): FederatedAccountRecord {
  return {
    id: row.id,
    userId: row.userId,
    provider: FEDERATED_PROVIDER_FROM_DB[row.provider] ?? "google",
    providerAccountId: row.providerAccountId,
    email: row.email,
    emailVerified: row.emailVerified,
    createdAt: row.createdAt.getTime(),
    lastLoginAt: row.lastLoginAt?.getTime() ?? null,
  };
}

/**
 * Organization settings.
 *
 * `find` must not upsert. Every authenticated request used to write an empty
 * update just to read CIDRs, which held the only Prisma connection and showed
 * up as P2024 on the dashboard. Missing row = schema defaults, empty allowlist.
 */
@Injectable()
export class PrismaSettingsRepository implements SettingsRepository {
  constructor(private readonly prisma: PrismaService) {}

  async find(organizationId: string): Promise<OrganizationSettingsRecord> {
    const row = await this.prisma.organizationSettings.findUnique({
      where: { organizationId },
    });
    if (row) return toSettingsRecord(row);
    return defaultSettings(organizationId);
  }

  async update(
    organizationId: string,
    changes: Partial<
      Pick<
        OrganizationSettingsRecord,
        | "sessionIdleMinutes"
        | "requireMfa"
        | "eventRetentionDays"
        | "signalRetentionDays"
        | "allowedCidrs"
      >
    >,
    at: number,
  ): Promise<OrganizationSettingsRecord> {
    const row = await this.prisma.organizationSettings.upsert({
      where: { organizationId },
      update: { ...changes, updatedAt: new Date(at) },
      create: { organizationId, ...changes },
    });

    return toSettingsRecord(row);
  }
}

function defaultSettings(organizationId: string): OrganizationSettingsRecord {
  return {
    organizationId,
    timezone: "UTC",
    defaultCurrency: "EUR",
    eventRetentionDays: 90,
    signalRetentionDays: 365,
    alertMinimumSeverity: "high",
    requireMfa: false,
    sessionIdleMinutes: 720,
    allowedCidrs: [],
    updatedAt: 0,
  };
}

function toSettingsRecord(row: {
  organizationId: string;
  timezone: string;
  defaultCurrency: string;
  eventRetentionDays: number;
  signalRetentionDays: number;
  alertMinimumSeverity: string;
  requireMfa: boolean;
  sessionIdleMinutes: number;
  allowedCidrs: string[];
  updatedAt: Date;
}): OrganizationSettingsRecord {
  return {
    organizationId: row.organizationId,
    timezone: row.timezone,
    defaultCurrency: toCurrency(row.defaultCurrency),
    eventRetentionDays: row.eventRetentionDays,
    signalRetentionDays: row.signalRetentionDays,
    alertMinimumSeverity: SIGNAL_SEVERITY_FROM_DB[row.alertMinimumSeverity] ?? "high",
    requireMfa: row.requireMfa,
    sessionIdleMinutes: row.sessionIdleMinutes,
    allowedCidrs: row.allowedCidrs ?? [],
    updatedAt: row.updatedAt.getTime(),
  };
}

/**
 * RAG document repository backed by pgvector.
 *
 * All embedding writes and all retrieval queries go through raw SQL — the
 * Prisma client has no first-class type for `vector`, and the HNSW index is
 * only exercised when the query uses the `<=>` operator the extension
 * provides. Non-vector fields (title, status, metadata) still use the typed
 * Prisma client so joins stay cheap and the schema is the single source of
 * truth for the column list.
 *
 * The hybrid retrieval query combines cosine similarity with a normalised
 * `ts_rank_cd` score in a single CTE pass, filters by tenant before the HNSW
 * probe and before the GIN probe, and returns at most `topK` rows ordered by
 * the weighted sum. No row ever leaves the database without the tenant
 * predicate, so a bug in application code cannot leak a chunk from another
 * organisation into an answer.
 */
@Injectable()
export class PrismaRagDocumentRepository {
  constructor(private readonly prisma: PrismaService) {}

  async upsertSource(draft: {
    id: string;
    organizationId: string;
    title: string;
    mimeType: string;
    byteSize: number;
    sourceUri: string | null;
    contentHash: string;
    embeddingModel: string;
    embeddingDim: number;
    tags: string[];
  }): Promise<{
    document: RagSourceRow;
    created: boolean;
  }> {
    // Natural idempotency: on conflict with (organizationId, contentHash) the
    // existing row is returned. `updatedAt` is explicitly set so Prisma does
    // not treat the no-op update as a value-less write.
    const existing = await this.prisma.ragDocumentSource.findUnique({
      where: {
        organizationId_contentHash: {
          organizationId: draft.organizationId,
          contentHash: draft.contentHash,
        },
      },
    });

    if (existing) {
      return { document: toSourceRow(existing), created: false };
    }

    const created = await this.prisma.ragDocumentSource.create({
      data: {
        id: draft.id,
        organizationId: draft.organizationId,
        title: draft.title,
        mimeType: draft.mimeType,
        byteSize: draft.byteSize,
        sourceUri: draft.sourceUri,
        contentHash: draft.contentHash,
        embeddingModel: draft.embeddingModel,
        embeddingDim: draft.embeddingDim,
        tags: draft.tags,
        updatedAt: new Date(),
      },
    });

    return { document: toSourceRow(created), created: true };
  }

  async markStatus(
    organizationId: string,
    documentId: string,
    status: RagSourceRow["status"],
    statusDetail?: string,
  ): Promise<void> {
    const now = new Date();
    await this.prisma.ragDocumentSource.updateMany({
      where: { id: documentId, organizationId },
      data: {
        status: STATUS_TO_DB[status],
        statusDetail: statusDetail ?? null,
        updatedAt: now,
        ...(status === "ready" ? { indexedAt: BigInt(now.getTime()) } : {}),
      },
    });
  }

  async replaceChunks(
    organizationId: string,
    documentId: string,
    chunks: readonly {
      id: string;
      documentId: string;
      organizationId: string;
      chunkIndex: number;
      content: string;
      tokenCount: number | null;
      embedding: readonly number[];
      embeddingModel: string;
      metadata: Record<string, unknown>;
    }[],
  ): Promise<void> {
    // One transaction: delete the previous chunks and insert the new ones
    // atomically, so a crash halfway through does not leave a document
    // partially indexed and retrieval visible to the operator.
    await this.prisma.$transaction(async (tx) => {
      await tx.ragDocumentChunk.deleteMany({ where: { documentId, organizationId } });

      for (const chunk of chunks) {
        // Prisma cannot bind a `vector` literal, so we build the column list
        // by hand and pass the embedding as a Postgres array literal. The
        // dimension is enforced by the column type, so a mis-sized vector
        // throws here with a legible error rather than silently truncating.
        const literal = toVectorLiteral(chunk.embedding);
        await tx.$executeRaw`
          INSERT INTO "rag_document_chunks" (
            "id", "documentId", "organizationId", "chunkIndex", "content",
            "tokenCount", "embedding", "embeddingModel", "metadata", "createdAt"
          )
          VALUES (
            ${chunk.id},
            ${chunk.documentId},
            ${chunk.organizationId},
            ${chunk.chunkIndex},
            ${chunk.content},
            ${chunk.tokenCount},
            ${literal}::vector,
            ${chunk.embeddingModel},
            ${chunk.metadata as unknown as Prisma.InputJsonValue}::jsonb,
            CURRENT_TIMESTAMP
          )
        `;
      }

      // Lift the model summary onto the source row. All chunks in one call
      // share one model (the service enforces this), so the "representative"
      // first chunk is the honest source for the UI column.
      const representative = chunks[0];
      await tx.ragDocumentSource.updateMany({
        where: { id: documentId, organizationId },
        data: {
          chunkCount: chunks.length,
          updatedAt: new Date(),
          ...(representative
            ? { embeddingModel: representative.embeddingModel }
            : {}),
        },
      });
    });
  }

  async find(organizationId: string, id: string): Promise<RagSourceRow | null> {
    const row = await this.prisma.ragDocumentSource.findFirst({ where: { id, organizationId } });
    return row ? toSourceRow(row) : null;
  }

  async list(query: { organizationId: string; limit: number }): Promise<RagSourceRow[]> {
    const rows = await this.prisma.ragDocumentSource.findMany({
      where: { organizationId: query.organizationId },
      orderBy: { createdAt: "desc" },
      take: query.limit,
    });
    return rows.map(toSourceRow);
  }

  async delete(organizationId: string, id: string): Promise<boolean> {
    // deleteMany returns a count, which is the honest way to answer "did
    // anything happen" without round-tripping through a prior find — and
    // avoids a 404 thrown as an exception that the service layer would just
    // translate back into a boolean.
    const result = await this.prisma.ragDocumentSource.deleteMany({
      where: { id, organizationId },
    });
    return result.count > 0;
  }

  async search(query: {
    organizationId: string;
    embedding: readonly number[];
    text: string;
    embeddingModel: string;
    topK: number;
    vectorWeight: number;
  }): Promise<Array<{
    chunkId: string;
    documentId: string;
    title: string;
    chunkIndex: number;
    content: string;
    tags: string[];
    vectorScore: number;
    lexicalScore: number;
    score: number;
    metadata: Record<string, unknown>;
  }>> {
    const vectorLiteral = toVectorLiteral(query.embedding);
    const vectorWeight = Math.max(0, Math.min(1, query.vectorWeight));
    const lexicalWeight = 1 - vectorWeight;

    // The CTE computes raw scores for every candidate chunk that matches the
    // tenant + model predicate; the outer SELECT normalises each half into
    // [0, 1] and combines them with the configured weights. ts_rank_cd is
    // bounded in theory but unbounded in practice, so it is clamped and
    // divided by a reference value — anything above 1 saturates. The vector
    // half comes from `<=>` which returns distance in [0, 2]; we convert to
    // similarity in [0, 1] by `1 - distance/2`.
    const rows = await this.prisma.$queryRaw<Array<{
      chunkId: string;
      documentId: string;
      title: string;
      chunkIndex: number;
      content: string;
      tags: string[];
      vectorScore: number;
      lexicalScore: number;
      score: number;
      metadata: Prisma.JsonValue;
    }>>`
      WITH candidates AS (
        SELECT
          c."id"             AS "chunkId",
          c."documentId"     AS "documentId",
          s."title"          AS "title",
          c."chunkIndex"     AS "chunkIndex",
          c."content"        AS "content",
          s."tags"           AS "tags",
          c."metadata"       AS "metadata",
          1 - (c."embedding" <=> ${vectorLiteral}::vector) / 2             AS "vectorScore",
          COALESCE(
            LEAST(
              ts_rank_cd(c."tsv", plainto_tsquery('simple', ${query.text})) / 0.3,
              1.0
            ),
            0
          )                                                                 AS "lexicalScore"
        FROM "rag_document_chunks" c
        JOIN "rag_document_sources" s ON s."id" = c."documentId"
        WHERE c."organizationId" = ${query.organizationId}
          AND c."embeddingModel" = ${query.embeddingModel}
          AND c."embedding" IS NOT NULL
      )
      SELECT
        "chunkId",
        "documentId",
        "title",
        "chunkIndex",
        "content",
        "tags",
        "metadata",
        "vectorScore",
        "lexicalScore",
        "vectorScore" * ${vectorWeight}::float8 + "lexicalScore" * ${lexicalWeight}::float8 AS "score"
      FROM candidates
      ORDER BY "score" DESC
      LIMIT ${query.topK}
    `;

    return rows.map((row) => ({
      chunkId: row.chunkId,
      documentId: row.documentId,
      title: row.title,
      chunkIndex: row.chunkIndex,
      content: row.content,
      tags: row.tags ?? [],
      vectorScore: Number(row.vectorScore),
      lexicalScore: Number(row.lexicalScore),
      score: Number(row.score),
      metadata: (row.metadata ?? {}) as Record<string, unknown>,
    }));
  }
}

/** Public shape of a source row, independent of the Prisma-generated type. */
export interface RagSourceRow {
  id: string;
  organizationId: string;
  title: string;
  mimeType: string;
  byteSize: number;
  sourceUri: string | null;
  contentHash: string;
  chunkCount: number;
  embeddingModel: string;
  embeddingDim: number;
  status: "pending" | "processing" | "ready" | "failed";
  statusDetail: string | null;
  tags: string[];
  createdAt: number;
  updatedAt: number;
  indexedAt: number | null;
}

const STATUS_FROM_DB: Record<string, RagSourceRow["status"]> = {
  PENDING: "pending",
  PROCESSING: "processing",
  READY: "ready",
  FAILED: "failed",
};

const STATUS_TO_DB: Record<RagSourceRow["status"], "PENDING" | "PROCESSING" | "READY" | "FAILED"> = {
  pending: "PENDING",
  processing: "PROCESSING",
  ready: "READY",
  failed: "FAILED",
};

function toSourceRow(row: {
  id: string;
  organizationId: string;
  title: string;
  mimeType: string;
  byteSize: number;
  sourceUri: string | null;
  contentHash: string;
  chunkCount: number;
  embeddingModel: string;
  embeddingDim: number;
  status: string;
  statusDetail: string | null;
  tags: string[];
  createdAt: Date;
  updatedAt: Date;
  indexedAt: bigint | null;
}): RagSourceRow {
  return {
    id: row.id,
    organizationId: row.organizationId,
    title: row.title,
    mimeType: row.mimeType,
    byteSize: row.byteSize,
    sourceUri: row.sourceUri,
    contentHash: row.contentHash,
    chunkCount: row.chunkCount,
    embeddingModel: row.embeddingModel,
    embeddingDim: row.embeddingDim,
    status: STATUS_FROM_DB[row.status] ?? "pending",
    statusDetail: row.statusDetail,
    tags: row.tags ?? [],
    createdAt: row.createdAt.getTime(),
    updatedAt: row.updatedAt.getTime(),
    indexedAt: row.indexedAt === null ? null : Number(row.indexedAt),
  };
}

/**
 * Serialises a vector into the literal pgvector accepts: `'[0.1,0.2,...]'`.
 *
 * NaN and Infinity are rejected rather than being stringified: both would
 * cause the pgvector cast to fail at insert time with a less helpful error
 * than refusing them here.
 */
function toVectorLiteral(embedding: readonly number[]): string {
  const parts: string[] = [];
  for (let i = 0; i < embedding.length; i += 1) {
    const value = embedding[i]!;
    if (!Number.isFinite(value)) {
      throw new Error(`Embedding contains non-finite value at index ${i}`);
    }
    parts.push(value.toString());
  }
  return `[${parts.join(",")}]`;
}

/**
 * ML prediction cache backed by Postgres.
 *
 * Thin wrapper around Prisma — all the storage decisions live in the
 * schema and the migration (payload as JSONB, denormalised metadata
 * columns for cheap filtering, enum for kinds). The adapter translates
 * between the TS domain shape (lowercase kind strings matching the Node
 * convention everywhere else) and the Prisma enum (SCREAMING_CASE,
 * matching the convention in this file).
 */

type PrismaMlKind = "SLA_RISK" | "ANOMALY_SERIES" | "FORECAST" | "CONFORMANCE";
type TsMlKind = "sla-risk" | "anomaly-series" | "forecast" | "conformance";

const ML_KIND_TO_DB: Record<TsMlKind, PrismaMlKind> = {
  "sla-risk": "SLA_RISK",
  "anomaly-series": "ANOMALY_SERIES",
  forecast: "FORECAST",
  conformance: "CONFORMANCE",
};

const ML_KIND_FROM_DB: Record<PrismaMlKind, TsMlKind> = {
  SLA_RISK: "sla-risk",
  ANOMALY_SERIES: "anomaly-series",
  FORECAST: "forecast",
  CONFORMANCE: "conformance",
};

export interface PrismaMlPredictionRow {
  id: string;
  organizationId: string;
  processId: string | null;
  kind: TsMlKind;
  computedAt: number;
  payload: Record<string, unknown>;
  modelName: string;
  modelVersion: string;
  modelFramework: string;
  dataFingerprint: string;
  summary: string;
  createdAt: number;
}

@Injectable()
export class PrismaMlPredictionRepository {
  constructor(private readonly prisma: PrismaService) {}

  async insert(draft: {
    id: string;
    organizationId: string;
    processId: string | null;
    kind: TsMlKind;
    computedAt: number;
    payload: Record<string, unknown>;
    modelName: string;
    modelVersion: string;
    modelFramework: string;
    dataFingerprint: string;
    summary: string;
  }): Promise<PrismaMlPredictionRow> {
    const row = await this.prisma.mlPrediction.create({
      data: {
        id: draft.id,
        organizationId: draft.organizationId,
        processId: draft.processId,
        kind: ML_KIND_TO_DB[draft.kind],
        computedAt: BigInt(draft.computedAt),
        payload: draft.payload as unknown as Prisma.InputJsonValue,
        modelName: draft.modelName,
        modelVersion: draft.modelVersion,
        modelFramework: draft.modelFramework,
        dataFingerprint: draft.dataFingerprint,
        summary: draft.summary,
      },
    });
    return toMlRow(row);
  }

  async latest(
    organizationId: string,
    kind: TsMlKind,
    processId?: string | null,
  ): Promise<PrismaMlPredictionRow | null> {
    const row = await this.prisma.mlPrediction.findFirst({
      where: {
        organizationId,
        kind: ML_KIND_TO_DB[kind],
        // Explicit undefined → ignore the filter. Null → match rows whose
        // processId is itself null. Same semantics as the memory adapter.
        ...(processId !== undefined ? { processId: processId ?? null } : {}),
      },
      orderBy: { computedAt: "desc" },
    });
    return row ? toMlRow(row) : null;
  }

  async list(query: {
    organizationId: string;
    kinds?: readonly TsMlKind[];
    processId?: string | null;
    limit: number;
  }): Promise<PrismaMlPredictionRow[]> {
    const rows = await this.prisma.mlPrediction.findMany({
      where: {
        organizationId: query.organizationId,
        ...(query.kinds && query.kinds.length > 0
          ? { kind: { in: query.kinds.map((k) => ML_KIND_TO_DB[k]) } }
          : {}),
        ...(query.processId !== undefined ? { processId: query.processId ?? null } : {}),
      },
      orderBy: { computedAt: "desc" },
      take: query.limit,
    });
    return rows.map(toMlRow);
  }
}

function toMlRow(row: {
  id: string;
  organizationId: string;
  processId: string | null;
  kind: string;
  computedAt: bigint;
  payload: Prisma.JsonValue;
  modelName: string;
  modelVersion: string;
  modelFramework: string;
  dataFingerprint: string;
  summary: string;
  createdAt: Date;
}): PrismaMlPredictionRow {
  return {
    id: row.id,
    organizationId: row.organizationId,
    processId: row.processId,
    kind: ML_KIND_FROM_DB[row.kind as PrismaMlKind] ?? "sla-risk",
    computedAt: Number(row.computedAt),
    payload: (row.payload as Record<string, unknown> | null) ?? {},
    modelName: row.modelName,
    modelVersion: row.modelVersion,
    modelFramework: row.modelFramework,
    dataFingerprint: row.dataFingerprint,
    summary: row.summary,
    createdAt: row.createdAt.getTime(),
  };
}

// ── AI change records ───────────────────────────────────────────────────────

type AiChangeRow = Prisma.AiChangeRecordGetPayload<Record<string, never>>;

@Injectable()
export class PrismaAiChangeRepository implements AiChangeRepository {
  constructor(private readonly prisma: PrismaService) {}

  async upsert(record: AiChangeRecord): Promise<AiChangeRecord> {
    const row = toAiChangeRow(record);
    const saved = await this.prisma.aiChangeRecord.upsert({
      where: { id: record.id },
      create: row,
      update: row,
    });
    return fromAiChangeRow(saved);
  }

  async findByPr(
    organizationId: string,
    source: string,
    repository: string,
    prNumber: number,
  ): Promise<AiChangeRecord | null> {
    const row = await this.prisma.aiChangeRecord.findUnique({
      where: {
        organizationId_source_repository_prNumber: { organizationId, source, repository, prNumber },
      },
    });
    return row ? fromAiChangeRow(row) : null;
  }

  async findBySha(organizationId: string, sha: string): Promise<AiChangeRecord | null> {
    const row = await this.prisma.aiChangeRecord.findFirst({
      where: { organizationId, mergeCommitSha: sha },
      orderBy: { updatedAt: "desc" },
    });
    return row ? fromAiChangeRow(row) : null;
  }

  async findById(organizationId: string, id: string): Promise<AiChangeRecord | null> {
    const row = await this.prisma.aiChangeRecord.findFirst({ where: { id, organizationId } });
    return row ? fromAiChangeRow(row) : null;
  }

  async list(query: AiChangeQuery): Promise<AiChangeRecord[]> {
    const rows = await this.prisma.aiChangeRecord.findMany({
      where: {
        organizationId: query.organizationId,
        ...(query.processId ? { processId: query.processId } : {}),
        ...(query.repository ? { repository: query.repository } : {}),
        ...(query.actorType ? { actorType: ACTOR_TYPE_TO_DB[query.actorType] as never } : {}),
        ...(query.from !== undefined || query.to !== undefined
          ? {
              openedAt: {
                ...(query.from !== undefined ? { gte: BigInt(query.from) } : {}),
                ...(query.to !== undefined ? { lte: BigInt(query.to) } : {}),
              },
            }
          : {}),
      },
      orderBy: [{ openedAt: "desc" }, { id: "desc" }],
      take: Math.min(query.limit ?? 100, 200),
    });
    return rows.map(fromAiChangeRow);
  }

  async delete(organizationId: string, id: string): Promise<void> {
    await this.prisma.aiChangeRecord.deleteMany({ where: { id, organizationId } });
  }
}

function toAiChangeRow(record: AiChangeRecord): Prisma.AiChangeRecordUncheckedCreateInput {
  return {
    id: record.id,
    organizationId: record.organizationId,
    source: record.source,
    repository: record.repository,
    prNumber: record.prNumber,
    actorType: ACTOR_TYPE_TO_DB[record.actorType] as never,
    actorLogin: record.actorLogin,
    aiAgentVendor: record.aiAgentVendor,
    aiAgentSessionId: record.aiAgentSessionId,
    baseRef: record.baseRef,
    headSha: record.headSha,
    mergeCommitSha: record.mergeCommitSha,
    openedAt: record.openedAt === null ? null : BigInt(record.openedAt),
    firstReviewAt: record.firstReviewAt === null ? null : BigInt(record.firstReviewAt),
    firstHumanApprovalAt:
      record.firstHumanApprovalAt === null ? null : BigInt(record.firstHumanApprovalAt),
    humanReviewCount: record.humanReviewCount,
    mergedAt: record.mergedAt === null ? null : BigInt(record.mergedAt),
    mergedBy: record.mergedBy,
    deployedAt: record.deployedAt === null ? null : BigInt(record.deployedAt),
    deployOutcome: record.deployOutcome,
    revertedAt: record.revertedAt === null ? null : BigInt(record.revertedAt),
    revertOfId: record.revertOfId,
    linkedSignalIds: record.linkedSignalIds,
    additions: record.additions,
    deletions: record.deletions,
    changedFiles: record.changedFiles,
    changedFilePaths: record.changedFilePaths,
    followUpFixes: record.followUpFixes as unknown as Prisma.InputJsonValue,
    processId: record.processId,
    reviewEventsSubscribed: record.reviewEventsSubscribed,
    title: record.title,
    htmlUrl: record.htmlUrl,
  };
}

function fromAiChangeRow(row: AiChangeRow): AiChangeRecord {
  return {
    id: row.id,
    organizationId: row.organizationId,
    source: row.source,
    repository: row.repository,
    prNumber: row.prNumber,
    actorType: ACTOR_TYPE_FROM_DB[row.actorType] ?? "unknown",
    actorLogin: row.actorLogin,
    aiAgentVendor: row.aiAgentVendor,
    aiAgentSessionId: row.aiAgentSessionId,
    baseRef: row.baseRef,
    headSha: row.headSha,
    mergeCommitSha: row.mergeCommitSha,
    openedAt: row.openedAt === null ? null : Number(row.openedAt),
    firstReviewAt: row.firstReviewAt === null ? null : Number(row.firstReviewAt),
    firstHumanApprovalAt:
      row.firstHumanApprovalAt === null ? null : Number(row.firstHumanApprovalAt),
    humanReviewCount: row.humanReviewCount,
    mergedAt: row.mergedAt === null ? null : Number(row.mergedAt),
    mergedBy: row.mergedBy,
    deployedAt: row.deployedAt === null ? null : Number(row.deployedAt),
    deployOutcome: row.deployOutcome,
    revertedAt: row.revertedAt === null ? null : Number(row.revertedAt),
    revertOfId: row.revertOfId,
    linkedSignalIds: row.linkedSignalIds,
    additions: row.additions,
    deletions: row.deletions,
    changedFiles: row.changedFiles,
    changedFilePaths: row.changedFilePaths,
    followUpFixes: parseFollowUps(row.followUpFixes),
    processId: row.processId,
    reviewEventsSubscribed: row.reviewEventsSubscribed,
    title: row.title,
    htmlUrl: row.htmlUrl,
    createdAt: row.createdAt.getTime(),
    updatedAt: row.updatedAt.getTime(),
  };
}

function parseFollowUps(value: Prisma.JsonValue): FollowUpFix[] {
  if (!Array.isArray(value)) return [];
  const fixes: FollowUpFix[] = [];
  for (const entry of value) {
    const record = asRecord(entry);
    if (!record) continue;
    if (typeof record.at !== "number" || typeof record.sha !== "string") continue;
    fixes.push({ at: record.at, sha: record.sha });
  }
  return fixes;
}
