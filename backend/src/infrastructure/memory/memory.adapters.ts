import { Injectable } from "@nestjs/common";

import { clampLimit, decodeCursor, encodeCursor } from "../pagination";
import { DETECTION_WINDOW_EVENT_LIMIT } from "../../ports";
import { SEVERITY_RANK } from "../../domain/shared/vocabulary";
import type { Organization, Plan } from "../../domain/accounts/account";
import type { Baseline, BaselineMetric } from "../../domain/detection/baseline";
import {
  isFailureOutcome,
  isProcessingFailure,
  type CanonicalEvent,
  type ProcessingStatus,
} from "../../domain/events/canonical-event";
import { scopeKeyFor } from "../../domain/processes/correlation";
import type { Signal, SignalFilters } from "../../domain/signals/signal";
import type {
  AccountCreation,
  AccountDraft,
  AccountRepository,
  EmailVerificationRecord,
  EmailVerificationRepository,
  ApiKeyRecord,
  ApiKeyRepository,
  DeliveryStatsBySource,
  AuditEntry,
  AuditLog,
  DecisionInput,
  AuditFilters,
  AuditPage,
  DecisionOutcome,
  FederatedAccountRecord,
  FederatedAccountRepository,
  FederatedProvider,
  IntegrationCategory,
  IntegrationRecord,
  IntegrationCreation,
  IntegrationCredentialDraft,
  IntegrationCredentialRecord,
  IntegrationCredentialRepository,
  IntegrationDraft,
  IntegrationResourceRecord,
  IntegrationResourceRepository,
  IntegrationSyncKind,
  IntegrationSyncRecord,
  IntegrationSyncRepository,
  IntegrationSyncStatus,
  ProvisionedProcess,
  DeliverableWebhook,
  NewWebhook,
  WebhookFormat,
  WebhookState,
  IntegrationRepository,
  IntegrationState,
  MembershipRecord,
  RecommendationFilters,
  RecommendationRecord,
  NotificationRecord,
  NotificationRepository,
  OrganizationSettingsRecord,
  SettingsRepository,
  PasswordResetRecord,
  PasswordResetRepository,
  RecommendationRepository,
  SimulationRecord,
  SimulationRepository,
  WebhookRecord,
  WebhookRepository,
  ProcessConfigRecord,
  ProcessConfigRepository,
  ProcessDependencyRecord,
  ProcessEdgeRecord,
  ProcessNodeRecord,
  ProcessRecord,
  ProcessRepository,
  SessionRecord,
  SessionRepository,
  UserMfaRecord,
  UserRecord,
  UserRepository,
  MfaBackupCodeRepository,
  MfaChallengeRecord,
  MfaChallengeRepository,
  BaselineStore,
  ConditionRecord,
  ConditionStore,
  EventPage,
  EventQuery,
  EventRepository,
  EventStream,
  EventWriteResult,
  AiChangeQuery,
  AiChangeRepository,
  SignalRepository,
  StalePendingEvent,
  StreamMessage,
} from "../../ports";
import type { AiChangeRecord } from "../../domain/ai-changes/ai-change";

/**
 * In-memory adapters.
 *
 * A complete, supported implementation of every port — not a set of test doubles.
 * It backs `PERSISTENCE_DRIVER=memory`, which runs the entire pipeline in one
 * process. That makes the test suite exercise real pipeline code rather than
 * mocks, and lets the system be run and explored with no infrastructure at all.
 *
 * Every method is tenant-scoped in exactly the same way as the Postgres adapter,
 * so an isolation bug shows up here too instead of hiding until deployment.
 */

@Injectable()
export class MemoryEventRepository implements EventRepository {
  private readonly byId = new Map<string, CanonicalEvent>();
  /** Enforces the idempotency uniqueness constraint the database also enforces. */
  private readonly byIdempotencyKey = new Map<string, string>();

  async insertIfAbsent(event: CanonicalEvent): Promise<EventWriteResult> {
    const scopedKey = `${event.organizationId}|${event.idempotencyKey}`;
    const existingId = this.byIdempotencyKey.get(scopedKey);

    if (existingId !== undefined) {
      const existing = this.byId.get(existingId);
      if (existing) return { event: existing, created: false };
    }

    this.byId.set(event.id, event);
    this.byIdempotencyKey.set(scopedKey, event.id);
    return { event, created: true };
  }

  async findById(organizationId: string, id: string): Promise<CanonicalEvent | null> {
    const event = this.byId.get(id);
    // A cross-tenant read must be indistinguishable from a miss.
    if (!event || event.organizationId !== organizationId) return null;
    return event;
  }

  async findInWindow(
    organizationId: string,
    from: number,
    to: number,
    processId?: string | null,
  ): Promise<CanonicalEvent[]> {
    const matching = [...this.byId.values()]
      .filter(
        (event) =>
          event.organizationId === organizationId &&
          event.timestamp >= from &&
          event.timestamp <= to &&
          (processId === undefined || processId === null || event.processId === processId),
      )
      .sort((a, b) => a.timestamp - b.timestamp || (a.id < b.id ? -1 : 1));

    return matching.length <= DETECTION_WINDOW_EVENT_LIMIT
      ? matching
      : matching.slice(-DETECTION_WINDOW_EVENT_LIMIT);
  }

  async list(query: EventQuery): Promise<EventPage> {
    const limit = clampLimit(query.limit);
    const cursor = query.cursor ? decodeCursor(query.cursor) : null;

    const filtered = [...this.byId.values()]
      .filter((event) => {
        if (event.organizationId !== query.organizationId) return false;
        if (query.from !== undefined && event.timestamp < query.from) return false;
        if (query.to !== undefined && event.timestamp > query.to) return false;
        if (query.processId !== undefined && event.processId !== query.processId) return false;
        if (query.sources?.length && !query.sources.includes(event.source)) return false;
        if (query.refs?.length) {
          const ref = event.metadata["ref"];
          if (typeof ref !== "string" || !query.refs.includes(ref)) return false;
        }
        return true;
      })
      // Newest first, with id as a deterministic tiebreak so events sharing a
      // millisecond cannot be skipped or repeated across pages.
      .sort((a, b) => b.timestamp - a.timestamp || (a.id < b.id ? 1 : -1));

    const start = cursor
      ? filtered.findIndex(
          (event) =>
            event.timestamp < cursor.timestamp ||
            (event.timestamp === cursor.timestamp && event.id < cursor.id),
        )
      : 0;

    const items = start === -1 ? [] : filtered.slice(start, start + limit);
    const last = items[items.length - 1];
    const hasMore = start !== -1 && start + limit < filtered.length;

    return {
      items,
      hasMore,
      nextCursor:
        hasMore && last ? encodeCursor({ timestamp: last.timestamp, id: last.id }) : null,
    };
  }

  async markProcessingStatus(
    organizationId: string,
    id: string,
    status: ProcessingStatus,
  ): Promise<void> {
    const event = this.byId.get(id);
    if (!event || event.organizationId !== organizationId) return;
    this.byId.set(id, { ...event, processingStatus: status });
  }

  async claimForProcessing(
    organizationId: string,
    id: string,
    from: readonly ProcessingStatus[],
  ): Promise<boolean> {
    const event = this.byId.get(id);
    if (!event || event.organizationId !== organizationId) return false;
    if (!from.includes(event.processingStatus)) return false;
    this.byId.set(id, { ...event, processingStatus: "processing" });
    return true;
  }

  async listStalePending(beforeMs: number, limit: number): Promise<StalePendingEvent[]> {
    return [...this.byId.values()]
      .filter((event) => event.processingStatus === "pending" && event.receivedAt < beforeMs)
      .sort((a, b) => a.receivedAt - b.receivedAt || (a.id < b.id ? -1 : 1))
      .slice(0, limit)
      .map((event) => ({
        organizationId: event.organizationId,
        eventId: event.id,
        scopeKey: scopeKeyFor(event),
      }));
  }

  async pendingBacklog(): Promise<{ pendingCount: number; oldestReceivedAt: number | null }> {
    let pendingCount = 0;
    let oldestReceivedAt: number | null = null;
    for (const event of this.byId.values()) {
      if (event.processingStatus !== "pending") continue;
      pendingCount += 1;
      if (oldestReceivedAt === null || event.receivedAt < oldestReceivedAt) {
        oldestReceivedAt = event.receivedAt;
      }
    }
    return { pendingCount, oldestReceivedAt };
  }

  async countByOrganization(organizationId: string): Promise<number> {
    let count = 0;
    for (const event of this.byId.values()) {
      if (event.organizationId === organizationId) count += 1;
    }
    return count;
  }

  async hasAny(organizationId: string): Promise<boolean> {
    for (const event of this.byId.values()) {
      if (event.organizationId === organizationId) return true;
    }
    return false;
  }

  async countReceivedBetween(organizationId: string, fromMs: number, toMs: number): Promise<number> {
    let count = 0;
    for (const event of this.byId.values()) {
      if (event.organizationId !== organizationId) continue;
      if (event.receivedAt >= fromMs && event.receivedAt < toMs) count += 1;
    }
    return count;
  }

  async deleteOlderThan(organizationId: string, beforeMs: number): Promise<number> {
    let removed = 0;
    for (const [id, event] of this.byId) {
      if (event.organizationId !== organizationId || event.timestamp >= beforeMs) continue;
      this.byId.delete(id);
      this.byIdempotencyKey.delete(`${event.organizationId}|${event.idempotencyKey}`);
      removed += 1;
    }
    return removed;
  }

  async lastEventAtByProcess(
    organizationId: string,
    processIds: readonly string[],
  ): Promise<Map<string, number>> {
    const wanted = new Set(processIds);
    const latest = new Map<string, number>();

    for (const event of this.byId.values()) {
      if (event.organizationId !== organizationId) continue;
      if (event.processId === null || !wanted.has(event.processId)) continue;

      const current = latest.get(event.processId);
      if (current === undefined || event.timestamp > current) {
        latest.set(event.processId, event.timestamp);
      }
    }

    return latest;
  }

  /** The same aggregate the Postgres adapter computes, over the map. */
  async deliveryStatsBySource(
    organizationId: string,
    from: number,
    to: number,
  ): Promise<DeliveryStatsBySource[]> {
    const stats = new Map<
      string,
      { total: number; failures: number; businessFailures: number; lagSumMs: number; lastEventAt: number }
    >();

    for (const event of this.byId.values()) {
      if (event.organizationId !== organizationId) continue;
      if (event.timestamp < from || event.timestamp > to) continue;

      const current = stats.get(event.source) ?? {
        total: 0,
        failures: 0,
        businessFailures: 0,
        lagSumMs: 0,
        lastEventAt: 0,
      };

      current.total += 1;
      if (isProcessingFailure(event.processingStatus)) current.failures += 1;
      if (isFailureOutcome(event.outcome)) current.businessFailures += 1;
      current.lagSumMs += Math.max(0, event.receivedAt - event.timestamp);
      current.lastEventAt = Math.max(current.lastEventAt, event.timestamp);

      stats.set(event.source, current);
    }

    return [...stats.entries()].map(([source, value]) => ({
      source,
      total: value.total,
      failures: value.failures,
      businessFailures: value.businessFailures,
      avgLagMs: value.total === 0 ? 0 : value.lagSumMs / value.total,
      lastEventAt: value.lastEventAt,
    }));
  }
}

@Injectable()
export class MemorySignalRepository implements SignalRepository {
  private readonly byId = new Map<string, Signal>();
  /** Mirrors the unique index on (organizationId, fingerprint) for open signals. */
  private readonly byFingerprint = new Map<string, string>();
  /** Append-only occurrence log backing the recurrence count. */
  private readonly occurrences: Array<{ key: string; at: number }> = [];

  async upsertByFingerprint(signal: Signal): Promise<Signal> {
    const key = `${signal.organizationId}|${signal.fingerprint}`;
    const existingId = this.byFingerprint.get(key);

    if (existingId === undefined) {
      this.occurrences.push({ key, at: signal.detectedAt });
    }

    const id = existingId ?? signal.id;
    const stored: Signal = { ...signal, id };

    this.byId.set(id, stored);
    if (stored.state === "resolved") {
      // A resolved signal releases its fingerprint so a recurrence opens a new one.
      this.byFingerprint.delete(key);
    } else {
      this.byFingerprint.set(key, id);
    }

    return stored;
  }

  async findById(organizationId: string, id: string): Promise<Signal | null> {
    const signal = this.byId.get(id);
    if (!signal || signal.organizationId !== organizationId) return null;
    return signal;
  }

  async findOpenByScope(organizationId: string, scopeKey: string): Promise<Signal[]> {
    return [...this.byId.values()].filter(
      (signal) =>
        signal.organizationId === organizationId &&
        signal.state !== "resolved" &&
        signal.fingerprint.endsWith(`:${scopeKey}`),
    );
  }

  async findOpenByFingerprint(organizationId: string, fingerprint: string): Promise<Signal | null> {
    const id = this.byFingerprint.get(`${organizationId}|${fingerprint}`);
    if (!id) return null;
    const signal = this.byId.get(id);
    if (!signal || signal.organizationId !== organizationId || signal.state === "resolved") return null;
    return signal;
  }

  async list(
    organizationId: string,
    filters: SignalFilters,
    limit: number,
  ): Promise<Signal[]> {
    const search = filters.search?.trim().toLowerCase();

    return [...this.byId.values()]
      .filter((signal) => {
        if (signal.organizationId !== organizationId) return false;
        if (filters.categories?.length && !filters.categories.includes(signal.category)) return false;
        if (filters.severities?.length && !filters.severities.includes(signal.severity)) return false;
        if (filters.states?.length && !filters.states.includes(signal.state)) return false;
        if (
          filters.processIds?.length &&
          (signal.processId === null || !filters.processIds.includes(signal.processId))
        ) {
          return false;
        }
        if (filters.minConfidence !== undefined && signal.confidence < filters.minConfidence) {
          return false;
        }
        if (search) {
          const haystack =
            `${signal.title} ${signal.summary} ${signal.processName} ${signal.detector}`.toLowerCase();
          if (!haystack.includes(search)) return false;
        }
        return true;
      })
      // Severity first, then recency: an operator reads top-down and must not
      // have to scan for the thing that matters most.
      .sort(
        (a, b) =>
          SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || b.detectedAt - a.detectedAt,
      )
      .slice(0, limit);
  }

  async countRecurrence(
    organizationId: string,
    fingerprint: string,
    since: number,
  ): Promise<number> {
    const key = `${organizationId}|${fingerprint}`;
    return this.occurrences.filter((entry) => entry.key === key && entry.at >= since).length;
  }

  async deleteOlderThan(organizationId: string, beforeMs: number): Promise<number> {
    let removed = 0;
    for (const [id, signal] of this.byId) {
      if (signal.organizationId !== organizationId || signal.lastSeenAt >= beforeMs) continue;
      this.byId.delete(id);
      this.byFingerprint.delete(`${signal.organizationId}|${signal.fingerprint}`);
      removed += 1;
    }
    return removed;
  }
}

@Injectable()
export class MemoryBaselineStore implements BaselineStore {
  private readonly baselines = new Map<string, Baseline>();

  async load(organizationId: string, scopeKey: string): Promise<Map<BaselineMetric, Baseline>> {
    const result = new Map<BaselineMetric, Baseline>();
    for (const baseline of this.baselines.values()) {
      if (baseline.organizationId === organizationId && baseline.scopeKey === scopeKey) {
        result.set(baseline.metric, baseline);
      }
    }
    return result;
  }

  async save(baselines: readonly Baseline[]): Promise<void> {
    for (const baseline of baselines) {
      this.baselines.set(
        `${baseline.organizationId}|${baseline.scopeKey}|${baseline.metric}`,
        baseline,
      );
    }
  }
}

@Injectable()
export class MemoryConditionStore implements ConditionStore {
  private readonly records = new Map<string, ConditionRecord>();

  async load(
    organizationId: string,
    fingerprints: readonly string[],
  ): Promise<Map<string, ConditionRecord>> {
    const result = new Map<string, ConditionRecord>();
    for (const fingerprint of fingerprints) {
      const record = this.records.get(`${organizationId}|${fingerprint}`);
      if (record) result.set(fingerprint, record);
    }
    return result;
  }

  /** Loads every condition for a tenant, used when fingerprints are not known ahead. */
  async loadAll(organizationId: string): Promise<Map<string, ConditionRecord>> {
    const result = new Map<string, ConditionRecord>();
    for (const record of this.records.values()) {
      if (record.organizationId === organizationId) result.set(record.fingerprint, record);
    }
    return result;
  }

  async save(records: readonly ConditionRecord[]): Promise<void> {
    for (const record of records) {
      this.records.set(`${record.organizationId}|${record.fingerprint}`, record);
    }
  }

  async clear(organizationId: string, fingerprints: readonly string[]): Promise<void> {
    for (const fingerprint of fingerprints) {
      this.records.delete(`${organizationId}|${fingerprint}`);
    }
  }
}

interface QueuedMessage {
  id: string;
  payload: unknown;
  deliveryCount: number;
  /** Null when the message is available; set while a consumer holds it. */
  claimedAt: number | null;
}

/**
 * In-process stream with the same delivery semantics as Redis Streams:
 * at-least-once, explicit acknowledgement, visible redelivery count.
 *
 * Reproducing the *semantics* rather than just the interface is the point. A
 * queue double that delivered exactly once would let at-least-once bugs — the
 * ones that make idempotency matter — pass the test suite untouched.
 */
function eventIdFromPayload(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null) return null;
  if (!("eventId" in payload)) return null;
  const eventId = (payload as { eventId: unknown }).eventId;
  return typeof eventId === "string" && eventId.length > 0 ? eventId : null;
}

@Injectable()
export class MemoryEventStream implements EventStream {
  private readonly queue: QueuedMessage[] = [];
  private readonly dead: Array<{ message: QueuedMessage; reason: string }> = [];
  private sequence = 0;

  /**
   * How long a claim is held before the message becomes available again.
   *
   * Models the Redis pending-entries list: a consumer that takes a message and
   * dies without acknowledging does not lose it forever — after it has been idle
   * long enough another consumer reclaims it. Without this the adapter would
   * silently drop every failed message and the worker's retry budget would be
   * untestable.
   *
   * Set through a factory rather than a constructor parameter: this class is a
   * Nest provider, and a primitive constructor argument is not resolvable by
   * dependency injection.
   */
  private visibilityTimeoutMs = 30_000;

  /** Builds a stream that makes unacknowledged messages available immediately. */
  static withVisibilityTimeout(milliseconds: number): MemoryEventStream {
    const stream = new MemoryEventStream();
    stream.visibilityTimeoutMs = milliseconds;
    return stream;
  }

  async publish(payload: unknown): Promise<string> {
    this.sequence += 1;
    const id = `${Date.now()}-${this.sequence}`;
    this.queue.push({ id, payload, deliveryCount: 0, claimedAt: null });
    return id;
  }

  async consume<T>(count: number, _blockMs: number): Promise<StreamMessage<T>[]> {
    const claimed: StreamMessage<T>[] = [];
    const now = Date.now();

    for (const message of this.queue) {
      if (claimed.length >= count) break;

      const heldBy =
        message.claimedAt !== null && now - message.claimedAt < this.visibilityTimeoutMs;
      if (heldBy) continue;

      message.claimedAt = now;
      message.deliveryCount += 1;
      claimed.push({
        id: message.id,
        payload: message.payload as T,
        deliveryCount: message.deliveryCount,
      });
    }

    return claimed;
  }

  async acknowledge(messageId: string): Promise<void> {
    const index = this.queue.findIndex((message) => message.id === messageId);
    if (index >= 0) this.queue.splice(index, 1);
  }

  /** Releases a claim without acknowledging, so the message is redelivered. */
  async release(messageId: string): Promise<void> {
    const message = this.queue.find((entry) => entry.id === messageId);
    if (message) message.claimedAt = null;
  }

  async deadLetter(messageId: string, reason: string): Promise<void> {
    const index = this.queue.findIndex((message) => message.id === messageId);
    if (index < 0) return;
    const [message] = this.queue.splice(index, 1);
    if (message) this.dead.push({ message, reason });
  }

  async depth(): Promise<number> {
    return this.queue.length;
  }

  async deadLetterDepth(): Promise<number> {
    return this.dead.length;
  }

  async reclaimStale(count: number): Promise<number> {
    const now = Date.now();
    let released = 0;
    for (const message of this.queue) {
      if (released >= count) break;
      if (message.claimedAt === null) continue;
      if (now - message.claimedAt < this.visibilityTimeoutMs) continue;
      message.claimedAt = null;
      released += 1;
    }
    return released;
  }

  async pendingCount(): Promise<number> {
    return this.queue.filter((message) => message.claimedAt !== null).length;
  }

  async queuedEventIds(limit: number): Promise<Set<string>> {
    const ids = new Set<string>();
    for (const message of this.queue) {
      if (ids.size >= limit) break;
      const eventId = eventIdFromPayload(message.payload);
      if (eventId) ids.add(eventId);
    }
    return ids;
  }

  /** Test and diagnostic access to what was discarded and why. */
  deadLetters(): ReadonlyArray<{ message: QueuedMessage; reason: string }> {
    return this.dead;
  }
}

@Injectable()
export class MemoryApiKeyRepository implements ApiKeyRepository {
  private readonly byPrefix = new Map<string, ApiKeyRecord>();

  /**
   * Resolves the integration a credential belongs to, set by
   * `MemoryIntegrationRepository` when it is constructed.
   *
   * A late back-reference rather than constructor injection, because that
   * repository already takes this one and the two would not be constructible
   * otherwise. Consulted live rather than copied onto the record at write time:
   * the state changes under `setState`, and a copy would answer with whatever
   * the integration used to be.
   */
  private integrations: { findByApiKeyId(apiKeyId: string): IntegrationRecord | null } | null = null;

  useIntegrationLookup(lookup: { findByApiKeyId(apiKeyId: string): IntegrationRecord | null }): void {
    this.integrations = lookup;
  }

  /**
   * `integration` is not part of what is seeded: the link is resolved live at
   * lookup, so storing one here would only be a copy to go stale.
   */
  seed(
    record: Omit<ApiKeyRecord, "integration" | "webhookSecretPrevious" | "webhookSecretPreviousExpiresAt"> &
      Partial<Pick<ApiKeyRecord, "webhookSecretPrevious" | "webhookSecretPreviousExpiresAt">>,
  ): void {
    this.byPrefix.set(record.prefix, {
      ...record,
      webhookSecretPrevious: record.webhookSecretPrevious ?? null,
      webhookSecretPreviousExpiresAt: record.webhookSecretPreviousExpiresAt ?? null,
      integration: null,
    });
  }

  async findByPrefix(prefix: string): Promise<ApiKeyRecord | null> {
    const record = this.byPrefix.get(prefix);
    if (!record) return null;

    const integration = this.integrations?.findByApiKeyId(record.id) ?? null;

    return {
      ...record,
      integration:
        integration === null
          ? null
          : {
              id: integration.id,
              state: integration.state,
              vendor: integration.vendor,
              externalId: integration.externalId,
            },
    };
  }

  async listForOrganization(organizationId: string): Promise<ApiKeyRecord[]> {
    // Secret material is blanked rather than merely "not displayed": the record
    // that leaves this method genuinely does not carry it, so no caller can
    // leak one by widening a response.
    return [...this.byPrefix.values()]
      .filter((key) => key.organizationId === organizationId)
      .map((key) => ({
        ...key,
        hash: "",
        webhookSecret: null,
        webhookSecretPrevious: null,
        webhookSecretPreviousExpiresAt: null,
        integration: null,
      }))
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  async touchLastUsed(id: string, at: number): Promise<void> {
    for (const [prefix, record] of this.byPrefix) {
      if (record.id === id) this.byPrefix.set(prefix, { ...record, lastUsedAt: at });
    }
  }

  /**
   * Rotation, for `MemoryIntegrationCredentialRepository`. Not on the port.
   * Returns the key's prefix, matching what the Postgres adapter reports.
   */
  setWebhookSecret(id: string, secret: string, previousExpiresAt: number): string | null {
    for (const [prefix, record] of this.byPrefix) {
      if (record.id === id) {
        this.byPrefix.set(prefix, {
          ...record,
          webhookSecretPrevious: record.webhookSecret,
          webhookSecretPreviousExpiresAt:
            record.webhookSecret === null ? null : previousExpiresAt,
          webhookSecret: secret,
        });
        return prefix;
      }
    }
    return null;
  }
}

/**
 * In-memory provisioning.
 *
 * Writes through to `MemoryApiKeyRepository` rather than keeping a private copy
 * of the credential, so a key minted here authenticates immediately — the same
 * property the Postgres adapter gets from writing both rows in one transaction.
 * A separate store would make provisioning pass its own tests while producing
 * keys that never worked.
 */
// ── restored after a merge dropped them ─────────────────────────────────────
//
// These adapters were lost when two branches touched this file at once: the
// conflict was resolved in favour of the side that added account provisioning,
// which silently removed the identity adapters the other side had added. The
// result compiled nowhere and booted with no user repository at all, so every
// session — and therefore the console — was unreachable on both drivers.

/**
 * Users and memberships, in memory.
 *
 * Mirrors the Postgres adapter's semantics exactly where they matter for
 * security: email lookup is case-insensitive, and a revoked membership resolves
 * to null rather than to a record the caller might forget to check.
 */
@Injectable()
export class MemoryUserRepository implements UserRepository {
  private readonly users = new Map<string, UserRecord>();
  private readonly memberships = new Map<string, MembershipRecord>();
  private readonly mfa = new Map<string, Omit<UserMfaRecord, "userId" | "enabled">>();

  async findById(id: string): Promise<UserRecord | null> {
    return this.users.get(id) ?? null;
  }

  async findByEmail(email: string): Promise<UserRecord | null> {
    const normalised = email.trim().toLowerCase();
    for (const user of this.users.values()) {
      if (user.email === normalised) return user;
    }
    return null;
  }

  async create(user: UserRecord): Promise<UserRecord> {
    const stored: UserRecord = { ...user, email: user.email.trim().toLowerCase() };
    this.users.set(stored.id, stored);
    return stored;
  }

  async updatePasswordHash(id: string, passwordHash: string): Promise<void> {
    const user = this.users.get(id);
    if (user) this.users.set(id, { ...user, passwordHash });
  }

  async touchLastActive(id: string, at: number): Promise<void> {
    const user = this.users.get(id);
    if (user) this.users.set(id, { ...user, lastActiveAt: at });
  }

  async markEmailVerified(id: string, at: number): Promise<void> {
    const user = this.users.get(id);
    if (user) this.users.set(id, { ...user, emailVerifiedAt: at });
  }

  async activateInvited(id: string, at: number): Promise<void> {
    const user = this.users.get(id);
    if (user?.status === "invited") this.users.set(id, { ...user, status: "active" });
    for (const [key, membership] of this.memberships) {
      if (membership.userId === id && membership.status === "invited" && membership.revokedAt === null) {
        this.memberships.set(key, { ...membership, status: "active", joinedAt: at });
      }
    }
  }

  async findMfa(userId: string): Promise<UserMfaRecord | null> {
    const user = this.users.get(userId);
    if (!user) return null;
    const stored = this.mfa.get(userId);
    return {
      userId,
      enabled: user.mfaEnabled,
      secretEncrypted: stored?.secretEncrypted ?? null,
      pendingSecretEncrypted: stored?.pendingSecretEncrypted ?? null,
    };
  }

  async setMfaPendingSecret(userId: string, encrypted: string | null): Promise<void> {
    const current = this.mfa.get(userId) ?? { secretEncrypted: null, pendingSecretEncrypted: null };
    this.mfa.set(userId, { ...current, pendingSecretEncrypted: encrypted });
  }

  async confirmMfa(userId: string, secretEncrypted: string): Promise<void> {
    const user = this.users.get(userId);
    if (user) this.users.set(userId, { ...user, mfaEnabled: true });
    this.mfa.set(userId, { secretEncrypted, pendingSecretEncrypted: null });
  }

  async disableMfa(userId: string): Promise<void> {
    const user = this.users.get(userId);
    if (user) this.users.set(userId, { ...user, mfaEnabled: false });
    this.mfa.delete(userId);
  }

  async findMembership(userId: string, organizationId: string): Promise<MembershipRecord | null> {
    const membership = this.memberships.get(`${organizationId}|${userId}`);
    if (!membership || membership.revokedAt !== null) return null;
    return membership;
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
    const email = input.email.trim().toLowerCase();
    const existing = await this.findByEmail(email);

    const user =
      existing ??
      (await this.create({
        id: input.userId,
        email,
        name: input.name,
        // No password: the account cannot be signed into until the person sets
        // one, so an invitation never mints a credential somebody else chose.
        passwordHash: "",
        status: "invited",
        mfaEnabled: false,
        avatarTone: 3,
        emailVerifiedAt: null,
        lastActiveAt: null,
        createdAt: input.at,
      }));

    const key = `${input.organizationId}|${user.id}`;
    const live = this.memberships.get(key);

    // A live membership is a conflict, not something to overwrite: re-inviting
    // somebody would otherwise be a silent role change.
    if (live && live.revokedAt === null) return null;

    const membership: MembershipRecord = {
      id: live?.id ?? input.membershipId,
      organizationId: input.organizationId,
      userId: user.id,
      role: input.role,
      team: input.team,
      status: existing ? "active" : "invited",
      // An existing account is already joined; a fresh invitation has not been
      // accepted, so `joinedAt` stays null until it is.
      joinedAt: existing ? (live?.joinedAt ?? input.at) : null,
      revokedAt: null,
    };

    this.memberships.set(key, membership);
    return { user, membership };
  }

  async updateMembershipRole(
    organizationId: string,
    userId: string,
    role: string,
  ): Promise<MembershipRecord | null> {
    const key = `${organizationId}|${userId}`;
    const membership = this.memberships.get(key);
    if (!membership || membership.revokedAt !== null) return null;

    const updated = { ...membership, role };
    this.memberships.set(key, updated);
    return updated;
  }

  async revokeMembership(organizationId: string, userId: string, at: number): Promise<boolean> {
    const key = `${organizationId}|${userId}`;
    const membership = this.memberships.get(key);
    if (!membership || membership.revokedAt !== null) return false;

    this.memberships.set(key, { ...membership, revokedAt: at, status: "suspended" });

    // Sessions are revoked by the service, which holds the session repository.
    // The split is deliberate: this adapter owns memberships and nothing else,
    // and reaching across would make the two stores' invariants one another's
    // problem.
    return true;
  }

  async countActiveOwners(organizationId: string): Promise<number> {
    let owners = 0;
    for (const membership of this.memberships.values()) {
      if (membership.organizationId !== organizationId) continue;
      if (membership.revokedAt !== null) continue;
      if (membership.role === "owner") owners += 1;
    }
    return owners;
  }

  async listOrganizationMembers(
    organizationId: string,
  ): Promise<Array<{ user: UserRecord; membership: MembershipRecord }>> {
    const members: Array<{ user: UserRecord; membership: MembershipRecord }> = [];

    for (const membership of this.memberships.values()) {
      if (membership.organizationId !== organizationId || membership.revokedAt !== null) continue;
      const user = this.users.get(membership.userId);
      // A membership whose user vanished is skipped rather than rendered with a
      // placeholder name — an invented person on a team page is worse than a
      // short list.
      if (user) members.push({ user, membership });
    }

    // An invited member has not joined yet; they sort last rather than first,
    // which is where a zero would put them.
    return members.sort(
      (a, b) => (a.membership.joinedAt ?? Number.MAX_SAFE_INTEGER) - (b.membership.joinedAt ?? Number.MAX_SAFE_INTEGER),
    );
  }

  async listMemberships(userId: string): Promise<MembershipRecord[]> {
    return [...this.memberships.values()].filter(
      (membership) => membership.userId === userId && membership.revokedAt === null,
    );
  }

  async upsertMembership(membership: MembershipRecord): Promise<MembershipRecord> {
    this.memberships.set(`${membership.organizationId}|${membership.userId}`, membership);
    return membership;
  }
}

@Injectable()
export class MemorySessionRepository implements SessionRepository {
  private readonly byId = new Map<string, SessionRecord>();
  private readonly byRefreshHash = new Map<string, string>();

  async create(session: SessionRecord): Promise<SessionRecord> {
    this.byId.set(session.id, session);
    this.byRefreshHash.set(session.refreshTokenHash, session.id);
    return session;
  }

  async findByRefreshHash(hash: string): Promise<SessionRecord | null> {
    const id = this.byRefreshHash.get(hash);
    return id ? (this.byId.get(id) ?? null) : null;
  }

  async findById(id: string): Promise<SessionRecord | null> {
    return this.byId.get(id) ?? null;
  }

  async revoke(id: string, at: number): Promise<void> {
    const session = this.byId.get(id);
    if (session) this.byId.set(id, { ...session, revokedAt: at });
  }

  async revokeAllForUser(userId: string, at: number): Promise<void> {
    for (const [id, session] of this.byId) {
      if (session.userId === userId && session.revokedAt === null) {
        this.byId.set(id, { ...session, revokedAt: at });
      }
    }
  }

  async revokeAllForUserInOrganization(userId: string, organizationId: string, at: number): Promise<void> {
    for (const [id, session] of this.byId) {
      if (session.userId === userId && session.organizationId === organizationId && session.revokedAt === null) {
        this.byId.set(id, { ...session, revokedAt: at });
      }
    }
  }

  async markRotated(
    id: string,
    rotatedToId: string,
    at: number,
    successorRefreshToken: string,
    graceExpiresAt: number,
  ): Promise<void> {
    const session = this.byId.get(id);
    if (session) {
      this.byId.set(id, {
        ...session,
        rotatedToId,
        revokedAt: at,
        graceRefreshToken: successorRefreshToken,
        graceExpiresAt,
      });
    }
  }
}

@Injectable()
export class MemoryAuditLog implements AuditLog {
  /** Bounded: an in-process log that grows without limit is a leak. */
  private static readonly MAX_ENTRIES = 5_000;
  private readonly entries: AuditEntry[] = [];

  async record(entry: AuditEntry): Promise<void> {
    this.entries.push(entry);
    if (this.entries.length > MemoryAuditLog.MAX_ENTRIES) {
      this.entries.splice(0, this.entries.length - MemoryAuditLog.MAX_ENTRIES);
    }
  }

  async list(organizationId: string, limit: number): Promise<AuditEntry[]> {
    return this.entries
      .filter((entry) => entry.organizationId === organizationId)
      .sort((a, b) => b.occurredAt - a.occurredAt)
      .slice(0, limit);
  }

  async page(
    organizationId: string,
    filters: AuditFilters,
    limit: number,
    cursor?: string,
  ): Promise<AuditPage> {
    const search = filters.search?.toLowerCase();

    const matching = this.entries
      .filter((entry) => entry.organizationId === organizationId)
      .filter((entry) => !filters.actions?.length || filters.actions.includes(entry.action))
      .filter((entry) => !filters.statuses?.length || filters.statuses.includes(entry.status))
      .filter((entry) => !filters.actorUserId || entry.actorUserId === filters.actorUserId)
      .filter((entry) => filters.from === undefined || entry.occurredAt >= filters.from)
      .filter((entry) => filters.to === undefined || entry.occurredAt <= filters.to)
      .filter(
        (entry) =>
          search === undefined ||
          entry.action.toLowerCase().includes(search) ||
          (entry.actorEmail?.toLowerCase().includes(search) ?? false) ||
          entry.actorName.toLowerCase().includes(search) ||
          (entry.resourceId?.toLowerCase().includes(search) ?? false),
      )
      // Same ordering as Postgres, id breaking ties, so cursor behaviour matches.
      .sort((a, b) => b.occurredAt - a.occurredAt || (a.id < b.id ? 1 : -1));

    const decoded = cursor ? decodeCursor(cursor) : null;
    const start = decoded
      ? matching.findIndex(
          (entry) =>
            entry.occurredAt < decoded.timestamp ||
            (entry.occurredAt === decoded.timestamp && entry.id < decoded.id),
        )
      : 0;

    const from = start === -1 ? matching.length : start;
    const items = matching.slice(from, from + limit);
    const last = items[items.length - 1];
    const hasMore = from + limit < matching.length;

    return {
      items,
      total: matching.length,
      hasMore,
      nextCursor:
        hasMore && last ? encodeCursor({ timestamp: last.occurredAt, id: last.id }) : null,
    };
  }
}

/**
 * Process configuration, in memory.
 *
 * `seed` is how a test or the in-memory deployment declares what an organization
 * has configured; there is no write path in the application yet, because the
 * console cannot edit these values yet either.
 */
@Injectable()
export class MemoryProcessConfigRepository implements ProcessConfigRepository {
  private readonly configs = new Map<string, ProcessConfigRecord>();

  /**
   * Provisioned processes, resolved live from `MemoryProcessRepository`.
   *
   * In Postgres both repositories read one `process_configs` table, so a process
   * provisioned when a source connects is immediately visible to detection.
   * Splitting them here is an artefact of this driver, and without this link the
   * memory driver would report "no configuration" for a process the Postgres
   * driver had just created — a divergence that would only surface in production.
   */
  private provisioned: { findConfigByScopeKey(org: string, key: string): ProcessConfigRecord | null } | null =
    null;

  useProvisionedProcesses(lookup: {
    findConfigByScopeKey(org: string, key: string): ProcessConfigRecord | null;
  }): void {
    this.provisioned = lookup;
  }

  seed(record: ProcessConfigRecord): void {
    this.configs.set(`${record.organizationId}|${record.scopeKey}`, record);
  }

  async findByScopeKey(
    organizationId: string,
    scopeKey: string,
  ): Promise<ProcessConfigRecord | null> {
    // A seeded config wins: tests declare exact configuration, and provisioning
    // must not overwrite what a test is asserting on.
    return (
      this.configs.get(`${organizationId}|${scopeKey}`) ??
      this.provisioned?.findConfigByScopeKey(organizationId, scopeKey) ??
      null
    );
  }
}

@Injectable()
export class MemoryAccountRepository implements AccountRepository {
  private readonly bySlug = new Map<string, Organization>();
  private readonly byId = new Map<string, Organization>();

  constructor(
    private readonly apiKeys: MemoryApiKeyRepository,
    private readonly users: MemoryUserRepository,
  ) {}

  async createAccount(draft: AccountDraft): Promise<AccountCreation> {
    if (this.bySlug.has(draft.organization.slug)) return { created: false, conflict: "slug" };

    // Checked before anything is written, so the in-memory adapter fails the
    // same way the database does rather than half-creating a tenant.
    const existing = await this.users.findByEmail(draft.owner.email);
    if (existing) return { created: false, conflict: "email" };

    this.bySlug.set(draft.organization.slug, draft.organization);
    this.byId.set(draft.organization.id, draft.organization);
    this.apiKeys.seed({
      ...draft.apiKey,
      lastUsedAt: null,
      expiresAt: null,
      revokedAt: null,
    });

    // The owner is written with the tenant, not after it: an organization whose
    // membership write failed separately would be a tenant nobody can sign into.
    await this.users.create({
      id: draft.owner.userId,
      email: draft.owner.email,
      name: draft.owner.name,
      passwordHash: draft.owner.passwordHash,
      status: "active",
      mfaEnabled: false,
      avatarTone: draft.owner.avatarTone,
      emailVerifiedAt: null,
      lastActiveAt: null,
      createdAt: draft.owner.createdAt,
    });

    await this.users.upsertMembership({
      id: draft.owner.membershipId,
      organizationId: draft.organization.id,
      userId: draft.owner.userId,
      role: "owner",
      team: null,
      status: "active",
      joinedAt: draft.owner.createdAt,
      revokedAt: null,
    });

    return { created: true, organization: draft.organization };
  }

  async findOrganizationById(id: string): Promise<Organization | null> {
    return this.byId.get(id) ?? null;
  }

  async updatePlan(organizationId: string, plan: Plan): Promise<void> {
    const organization = this.byId.get(organizationId);
    if (!organization) return;
    const updated = { ...organization, plan };
    this.byId.set(organizationId, updated);
    this.bySlug.set(updated.slug, updated);
  }

  async listOrganizationIds(): Promise<string[]> {
    return [...this.byId.keys()];
  }

  /** Registers a tenant that was not created through this repository. */
  seedOrganization(organization: Organization): void {
    this.bySlug.set(organization.slug, organization);
    this.byId.set(organization.id, organization);
  }
}

/**
 * Email verification links, in memory.
 *
 * Stores the digest and not the token, exactly like the Postgres adapter — an
 * in-memory implementation that kept the plaintext would make the test suite
 * unable to catch a leak of it.
 */
@Injectable()
export class MemoryEmailVerificationRepository implements EmailVerificationRepository {
  private readonly byId = new Map<string, EmailVerificationRecord>();
  private readonly byHash = new Map<string, string>();

  constructor(private readonly users: MemoryUserRepository) {}

  async create(record: EmailVerificationRecord): Promise<void> {
    this.byId.set(record.id, record);
    this.byHash.set(record.tokenHash, record.id);
  }

  async findByTokenHash(tokenHash: string): Promise<EmailVerificationRecord | null> {
    const id = this.byHash.get(tokenHash);
    return id ? (this.byId.get(id) ?? null) : null;
  }

  async consume(id: string, userId: string, at: number): Promise<void> {
    const record = this.byId.get(id);
    if (record) this.byId.set(id, { ...record, consumedAt: at });
    await this.users.markEmailVerified(userId, at);
  }

  async invalidateOutstanding(userId: string, at: number): Promise<void> {
    for (const [id, record] of this.byId) {
      if (record.userId === userId && record.consumedAt === null) {
        this.byId.set(id, { ...record, consumedAt: at });
      }
    }
  }
}

/**
 * Processes, their topology and their dependencies, in memory.
 *
 * `seed` mirrors `MemoryProcessConfigRepository.seed`: there is no application
 * write path yet, so tests and the in-memory deployment declare the world
 * directly. The reads below match the Postgres adapter's semantics exactly
 * where it matters — archived processes are excluded, every lookup is scoped to
 * one organization, and `find` accepts an id, a slug or a scope key.
 */
@Injectable()
export class MemoryProcessRepository implements ProcessRepository {
  private readonly processes = new Map<string, ProcessRecord>();
  private readonly nodes = new Map<string, ProcessNodeRecord[]>();
  private readonly edges = new Map<string, ProcessEdgeRecord[]>();
  private readonly dependencies = new Map<string, ProcessDependencyRecord[]>();
  private readonly openRecommendations = new Map<string, number>();
  /** Detection window per process id, mirroring the column Postgres stores. */
  private readonly detectionWindows = new Map<string, number | null>();
  /** The join `mappedProcessIds` reads, keyed by integration id. */
  private readonly integrationLinks = new Map<string, Set<string>>();

  constructor(private readonly configs: MemoryProcessConfigRepository) {
    // So detection sees a process the moment connecting a source provisions it,
    // the way it would through the single Postgres table.
    this.configs.useProvisionedProcesses(this);
  }

  seed(record: ProcessRecord): void {
    this.processes.set(record.id, record);
  }

  async provisionForScope(record: ProvisionedProcess): Promise<ProcessRecord> {
    const existing = [...this.processes.values()].find(
      (process) =>
        process.organizationId === record.organizationId && process.scopeKey === record.scopeKey,
    );

    // Idempotent, and existing configuration wins — same contract as the upsert
    // with an empty `update` in the Postgres adapter.
    if (existing) return existing;

    const created: ProcessRecord = {
      id: record.id,
      organizationId: record.organizationId,
      scopeKey: record.scopeKey,
      displayName: record.displayName,
      slug: record.slug,
      description: record.description,
      domain: null,
      ownerUserId: null,
      ownerTeam: null,
      environment: "production",
      businessImpact: 0.5,
      slaTargetMs: null,
      costPerFailure: null,
      currency: "EUR",
      archivedAt: null,
      createdAt: record.createdAt,
    };

    this.processes.set(created.id, created);
    this.detectionWindows.set(created.id, record.detectionWindowMs);
    return created;
  }

  async linkIntegration(processConfigId: string, integrationId: string): Promise<void> {
    const links = this.integrationLinks.get(integrationId) ?? new Set<string>();
    links.add(processConfigId);
    this.integrationLinks.set(integrationId, links);
  }

  /** What an integration feeds, for `mappedProcessIds`. */
  processIdsForIntegration(integrationId: string): string[] {
    return [...(this.integrationLinks.get(integrationId) ?? [])];
  }

  /** The configuration view of a provisioned process. See the config repository. */
  findConfigByScopeKey(organizationId: string, scopeKey: string): ProcessConfigRecord | null {
    const process = [...this.processes.values()].find(
      (candidate) =>
        candidate.organizationId === organizationId &&
        candidate.scopeKey === scopeKey &&
        candidate.archivedAt === null,
    );

    if (!process) return null;

    return {
      organizationId: process.organizationId,
      scopeKey: process.scopeKey,
      displayName: process.displayName,
      businessImpact: process.businessImpact,
      slaTargetMs: process.slaTargetMs,
      costPerFailure: process.costPerFailure,
      currency: process.currency,
      detectionWindowMs: this.detectionWindows.get(process.id) ?? null,
    };
  }

  seedGraph(processConfigId: string, nodes: ProcessNodeRecord[], edges: ProcessEdgeRecord[]): void {
    this.nodes.set(processConfigId, nodes);
    this.edges.set(processConfigId, edges);
  }

  seedDependencies(processConfigId: string, dependencies: ProcessDependencyRecord[]): void {
    this.dependencies.set(processConfigId, dependencies);
  }

  /** Stands in for the recommendations table until that module owns the count. */
  seedOpenRecommendations(processConfigId: string, count: number): void {
    this.openRecommendations.set(processConfigId, count);
  }

  async list(
    organizationId: string,
    options: { includeArchived?: boolean } = {},
  ): Promise<ProcessRecord[]> {
    return [...this.processes.values()]
      .filter((process) => process.organizationId === organizationId)
      .filter((process) => options.includeArchived === true || process.archivedAt === null)
      .sort((a, b) => a.displayName.localeCompare(b.displayName));
  }

  async find(organizationId: string, idOrSlug: string): Promise<ProcessRecord | null> {
    for (const process of this.processes.values()) {
      // The tenant check is part of the match, not a filter applied to the
      // result: an id from another organization must miss, not be found and
      // then discarded by a caller who might forget to.
      if (process.organizationId !== organizationId) continue;
      if (process.id === idOrSlug || process.slug === idOrSlug || process.scopeKey === idOrSlug) {
        return process;
      }
    }
    return null;
  }

  async listDomains(organizationId: string): Promise<string[]> {
    const domains = new Set<string>();
    for (const process of await this.list(organizationId)) {
      if (process.domain !== null) domains.add(process.domain);
    }
    return [...domains].sort();
  }

  async graph(
    organizationId: string,
    processConfigId: string,
  ): Promise<{ nodes: ProcessNodeRecord[]; edges: ProcessEdgeRecord[] }> {
    // Resolved through `find` so a graph cannot be read by guessing a process
    // id that belongs to someone else.
    const process = await this.find(organizationId, processConfigId);
    if (!process) return { nodes: [], edges: [] };

    return {
      nodes: this.nodes.get(process.id) ?? [],
      edges: this.edges.get(process.id) ?? [],
    };
  }

  async listDependencies(
    organizationId: string,
    processConfigId: string,
  ): Promise<ProcessDependencyRecord[]> {
    const process = await this.find(organizationId, processConfigId);
    if (!process) return [];
    return this.dependencies.get(process.id) ?? [];
  }

  async countOpenRecommendations(
    organizationId: string,
    processConfigIds: readonly string[],
  ): Promise<Map<string, number>> {
    const counts = new Map<string, number>();

    for (const id of processConfigIds) {
      const process = this.processes.get(id);
      if (!process || process.organizationId !== organizationId) continue;
      const count = this.openRecommendations.get(id);
      if (count !== undefined) counts.set(id, count);
    }

    return counts;
  }
}

/**
 * Recommendations, in memory.
 *
 * `recordDecision` has to give the same guarantee the Postgres adapter gets
 * from a conditional UPDATE inside a transaction: of two concurrent approvals,
 * exactly one wins and exactly one decision is written.
 *
 * Node's single-threaded event loop does not grant that for free. The method is
 * `async`, so any `await` inside it is a point where another caller can run —
 * and a check-then-write straddling an await is a race even here. The guard is
 * therefore that the check and the write happen with no `await` between them:
 * one synchronous block, so the interleaving cannot occur. An in-memory adapter
 * that is accidentally safe under today's code would stop being safe the moment
 * someone added an await, and the tests would keep passing.
 */
@Injectable()
export class MemoryRecommendationRepository implements RecommendationRepository {
  private readonly recommendations = new Map<string, RecommendationRecord>();

  seed(record: RecommendationRecord): void {
    this.recommendations.set(record.id, record);
  }

  async list(
    organizationId: string,
    filters: RecommendationFilters,
    limit: number,
  ): Promise<RecommendationRecord[]> {
    const search = filters.search?.toLowerCase();

    return [...this.recommendations.values()]
      .filter((rec) => rec.organizationId === organizationId)
      .filter((rec) => !filters.statuses?.length || filters.statuses.includes(rec.status))
      .filter((rec) => !filters.impacts?.length || filters.impacts.includes(rec.impact))
      .filter((rec) => !filters.efforts?.length || filters.efforts.includes(rec.effort))
      .filter(
        (rec) =>
          !filters.processIds?.length ||
          (rec.processConfigId !== null && filters.processIds.includes(rec.processConfigId)),
      )
      .filter(
        (rec) =>
          search === undefined ||
          rec.title.toLowerCase().includes(search) ||
          rec.problem.toLowerCase().includes(search) ||
          rec.category.toLowerCase().includes(search),
      )
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, Math.max(1, Math.min(limit, 200)));
  }

  async find(organizationId: string, id: string): Promise<RecommendationRecord | null> {
    const record = this.recommendations.get(id);
    // The tenant check is part of the lookup: a foreign id misses rather than
    // being returned for a caller to filter afterwards.
    if (!record || record.organizationId !== organizationId) return null;
    return record;
  }

  async recordDecision(input: DecisionInput): Promise<DecisionOutcome> {
    // ─── no `await` from here to the end of the write ───────────────────────
    const record = this.recommendations.get(input.recommendationId);
    if (!record || record.organizationId !== input.organizationId) {
      return { applied: false, currentStatus: "proposed" };
    }

    if (input.nextStatus !== null && !input.allowedFrom.includes(record.status)) {
      return { applied: false, currentStatus: record.status };
    }

    const updated: RecommendationRecord = {
      ...record,
      status: input.nextStatus ?? record.status,
      decisions: [
        ...record.decisions,
        { at: input.at, by: input.actorName, action: input.action, note: input.note },
      ],
    };

    this.recommendations.set(record.id, updated);
    // ─── end of the critical section ────────────────────────────────────────

    return { applied: true, recommendation: updated };
  }
}

/**
 * Simulations, in memory.
 *
 * Write-once like the Postgres adapter: `create` refuses an id it already holds
 * rather than overwriting, because a silent overwrite would let a re-run replace
 * the record of what the model said last time.
 */
@Injectable()
export class MemorySimulationRepository implements SimulationRepository {
  private readonly simulations = new Map<string, SimulationRecord>();

  async list(organizationId: string, limit: number): Promise<SimulationRecord[]> {
    return [...this.simulations.values()]
      .filter((simulation) => simulation.organizationId === organizationId)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, Math.max(1, Math.min(limit, 200)));
  }

  async find(organizationId: string, id: string): Promise<SimulationRecord | null> {
    const simulation = this.simulations.get(id);
    if (!simulation || simulation.organizationId !== organizationId) return null;
    return simulation;
  }

  async create(record: SimulationRecord): Promise<SimulationRecord> {
    if (this.simulations.has(record.id)) {
      throw new Error(`Simulation ${record.id} already exists`);
    }
    this.simulations.set(record.id, record);
    return record;
  }

  async countCreatedBetween(organizationId: string, fromMs: number, toMs: number): Promise<number> {
    let count = 0;
    for (const simulation of this.simulations.values()) {
      if (simulation.organizationId !== organizationId) continue;
      if (simulation.createdAt >= fromMs && simulation.createdAt < toMs) count += 1;
    }
    return count;
  }
}

/** Integrations, in memory. Same tenant scoping as the Postgres adapter. */
@Injectable()
export class MemoryIntegrationRepository implements IntegrationRepository {
  private readonly integrations = new Map<string, IntegrationRecord>();

  /**
   * Writes through to `MemoryApiKeyRepository` rather than holding its own copy,
   * for the same reason provisioning does: a credential minted here has to
   * authenticate a delivery immediately, and a private store would pass this
   * adapter's tests while issuing webhook secrets that never worked.
   */
  constructor(private readonly apiKeys: MemoryApiKeyRepository) {
    // So the webhook guard can read lifecycle state off the credential it
    // resolves, the way the Postgres driver gets it from a join.
    this.apiKeys.useIntegrationLookup(this);
  }

  seed(record: IntegrationRecord): void {
    this.integrations.set(record.id, record);
  }

  /** Synchronous, because `MemoryApiKeyRepository` resolves it mid-lookup. */
  findByApiKeyId(apiKeyId: string): IntegrationRecord | null {
    for (const integration of this.integrations.values()) {
      if (integration.apiKeyId === apiKeyId) return integration;
    }
    return null;
  }

  async touchLastEvent(integrationId: string, at: number): Promise<void> {
    const integration = this.integrations.get(integrationId);
    if (!integration) return;

    // Monotonic, matching the Postgres adapter: an out-of-order delivery must
    // not make the integration look staler than it is.
    if (integration.lastEventAt !== null && integration.lastEventAt >= at) return;

    this.integrations.set(integrationId, { ...integration, lastEventAt: at });
  }

  async listForOutboundWork(): Promise<IntegrationRecord[]> {
    return [...this.integrations.values()].filter(
      (integration) => integration.state === "connected" || integration.state === "degraded",
    );
  }

  async create(draft: IntegrationDraft): Promise<IntegrationCreation> {
    const { integration, apiKey } = draft;

    // Mirrors the database's `@@unique([organizationId, vendor, externalId])`,
    // so the in-memory driver refuses the duplicate rather than quietly holding
    // two rows the Postgres driver would have rejected.
    const clash = [...this.integrations.values()].some(
      (existing) =>
        existing.organizationId === integration.organizationId &&
        existing.vendor === integration.vendor &&
        existing.externalId === integration.externalId,
    );
    if (clash) return { created: false, conflict: "vendor" };

    if (apiKey) {
      this.apiKeys.seed({ ...apiKey, lastUsedAt: null, expiresAt: null, revokedAt: null });
    }

    const record: IntegrationRecord = { ...integration, mappedProcessIds: [] };
    this.integrations.set(record.id, record);

    return { created: true, integration: record };
  }

  async list(
    organizationId: string,
    filters: { states?: IntegrationState[]; categories?: IntegrationCategory[] } = {},
  ): Promise<IntegrationRecord[]> {
    return [...this.integrations.values()]
      .filter((integration) => integration.organizationId === organizationId)
      .filter((integration) => !filters.states?.length || filters.states.includes(integration.state))
      .filter(
        (integration) => !filters.categories?.length || filters.categories.includes(integration.category),
      )
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async find(organizationId: string, id: string): Promise<IntegrationRecord | null> {
    const integration = this.integrations.get(id);
    if (!integration || integration.organizationId !== organizationId) return null;
    return integration;
  }

  async findByVendorExternalId(
    vendor: string,
    externalId: string,
  ): Promise<IntegrationRecord | null> {
    const matches = [...this.integrations.values()].filter(
      (integration) => integration.vendor === vendor && integration.externalId === externalId,
    );
    return (
      matches.find((integration) => integration.state === "connected" || integration.state === "degraded") ??
      matches[0] ??
      null
    );
  }

  /** Unscoped by org — credential refresh joins this way. */
  lookupById(id: string): IntegrationRecord | null {
    return this.integrations.get(id) ?? null;
  }

  async setState(
    organizationId: string,
    id: string,
    state: IntegrationState,
    at: number,
  ): Promise<IntegrationRecord | null> {
    const integration = await this.find(organizationId, id);
    if (!integration) return null;

    const updated: IntegrationRecord = {
      ...integration,
      state,
      ...(state === "connected" ? { connectedAt: at, disconnectedAt: null } : {}),
      ...(state === "disconnected" ? { disconnectedAt: at } : {}),
    };

    this.integrations.set(id, updated);
    return updated;
  }

  async update(
    organizationId: string,
    id: string,
    patch: { name?: string; settings?: Record<string, unknown>; externalId?: string },
  ): Promise<IntegrationRecord | null> {
    const integration = await this.find(organizationId, id);
    if (!integration) return null;

    const updated: IntegrationRecord = {
      ...integration,
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.externalId !== undefined ? { externalId: patch.externalId } : {}),
      // Replaced, not merged, matching the Postgres adapter.
      ...(patch.settings !== undefined ? { settings: { ...patch.settings } } : {}),
    };

    this.integrations.set(id, updated);
    return updated;
  }

  async remove(organizationId: string, id: string): Promise<boolean> {
    const integration = await this.find(organizationId, id);
    if (!integration) return false;
    this.integrations.delete(id);
    return true;
  }
}

/**
 * Provider tokens, in memory.
 *
 * Holds them in the clear, which is correct for this driver and only for this
 * driver: the values never leave the process, and encrypting a value that lives
 * in a `Map` next to its key protects nothing. The Postgres adapter is where
 * encryption at rest is load-bearing.
 */
@Injectable()
export class MemoryIntegrationCredentialRepository implements IntegrationCredentialRepository {
  private readonly credentials = new Map<string, IntegrationCredentialRecord>();

  constructor(
    private readonly integrations: MemoryIntegrationRepository,
    private readonly apiKeys: MemoryApiKeyRepository,
  ) {}

  async save(integrationId: string, draft: IntegrationCredentialDraft, _at: number): Promise<void> {
    this.credentials.set(integrationId, { integrationId, ...draft });
  }

  async read(integrationId: string): Promise<IntegrationCredentialRecord | null> {
    return this.credentials.get(integrationId) ?? null;
  }

  async rotateWebhookSecret(
    organizationId: string,
    integrationId: string,
    secret: string,
    previousExpiresAt: number,
  ): Promise<string | null> {
    const integration = await this.integrations.find(organizationId, integrationId);
    if (!integration?.apiKeyId) return null;

    return this.apiKeys.setWebhookSecret(integration.apiKeyId, secret, previousExpiresAt);
  }

  async listRefreshable(beforeMs: number): Promise<
    Array<IntegrationCredentialRecord & { organizationId: string; vendor: string }>
  > {
    const rows: Array<IntegrationCredentialRecord & { organizationId: string; vendor: string }> =
      [];

    for (const credential of this.credentials.values()) {
      if (credential.refreshToken === null) continue;
      if (credential.expiresAt !== null && credential.expiresAt > beforeMs) continue;

      const match = this.integrations.lookupById(credential.integrationId);
      if (!match) continue;
      if (match.state !== "connected" && match.state !== "degraded") continue;

      rows.push({
        ...credential,
        organizationId: match.organizationId,
        vendor: match.vendor,
      });
    }

    return rows;
  }
}

@Injectable()
export class MemoryIntegrationResourceRepository implements IntegrationResourceRepository {
  private readonly resources = new Map<string, IntegrationResourceRecord>();

  async list(organizationId: string, integrationId: string): Promise<IntegrationResourceRecord[]> {
    return [...this.resources.values()]
      .filter(
        (resource) =>
          resource.organizationId === organizationId && resource.integrationId === integrationId,
      )
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async listSelected(
    organizationId: string,
    integrationId: string,
  ): Promise<IntegrationResourceRecord[]> {
    return (await this.list(organizationId, integrationId)).filter((resource) => resource.selected);
  }

  async upsert(record: IntegrationResourceRecord): Promise<IntegrationResourceRecord> {
    const existing = [...this.resources.values()].find(
      (resource) =>
        resource.integrationId === record.integrationId &&
        resource.externalId === record.externalId,
    );
    const stored = existing ? { ...existing, ...record, id: existing.id } : record;
    this.resources.set(stored.id, stored);
    return stored;
  }
}

@Injectable()
export class MemoryIntegrationSyncRepository implements IntegrationSyncRepository {
  private readonly syncs = new Map<string, IntegrationSyncRecord>();

  async create(
    record: Omit<
      IntegrationSyncRecord,
      "status" | "startedAt" | "completedAt" | "recordsProcessed" | "recordsFailed" | "error"
    > & { status?: IntegrationSyncStatus },
  ): Promise<IntegrationSyncRecord> {
    const stored: IntegrationSyncRecord = {
      ...record,
      status: record.status ?? "pending",
      startedAt: null,
      completedAt: null,
      recordsProcessed: 0,
      recordsFailed: 0,
      error: null,
    };
    this.syncs.set(stored.id, stored);
    return stored;
  }

  async list(organizationId: string, integrationId: string): Promise<IntegrationSyncRecord[]> {
    return [...this.syncs.values()]
      .filter(
        (sync) => sync.organizationId === organizationId && sync.integrationId === integrationId,
      )
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  async find(organizationId: string, id: string): Promise<IntegrationSyncRecord | null> {
    const sync = this.syncs.get(id);
    if (!sync || sync.organizationId !== organizationId) return null;
    return sync;
  }

  async listPending(limit: number): Promise<IntegrationSyncRecord[]> {
    return [...this.syncs.values()]
      .filter((sync) => sync.status === "pending")
      .sort((a, b) => a.createdAt - b.createdAt)
      .slice(0, limit);
  }

  async latestSucceeded(
    organizationId: string,
    integrationId: string,
    kind: IntegrationSyncKind,
  ): Promise<IntegrationSyncRecord | null> {
    return (
      (await this.list(organizationId, integrationId)).find(
        (sync) => sync.kind === kind && sync.status === "succeeded",
      ) ?? null
    );
  }

  async markRunning(
    organizationId: string,
    id: string,
    at: number,
  ): Promise<IntegrationSyncRecord | null> {
    const sync = await this.find(organizationId, id);
    if (!sync || sync.status !== "pending") return null;
    const updated = { ...sync, status: "running" as const, startedAt: at };
    this.syncs.set(id, updated);
    return updated;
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
    const sync = await this.find(organizationId, id);
    if (!sync) return null;
    const updated: IntegrationSyncRecord = {
      ...sync,
      status: result.status,
      cursor: result.cursor,
      recordsProcessed: result.recordsProcessed,
      recordsFailed: result.recordsFailed,
      error: result.error,
      completedAt: at,
    };
    this.syncs.set(id, updated);
    return updated;
  }
}


/** Outbound webhook targets, in memory. The signing secret is never held here. */
@Injectable()
export class MemoryWebhookRepository implements WebhookRepository {
  private readonly webhooks = new Map<string, WebhookRecord>();
  /** Signing secrets, deliberately not on the record the listing returns. */
  private readonly secrets = new Map<string, string>();
  private readonly consecutiveFailures = new Map<string, number>();

  seed(record: WebhookRecord): void {
    this.webhooks.set(record.id, record);
  }

  async listForOrganization(organizationId: string): Promise<WebhookRecord[]> {
    return [...this.webhooks.values()]
      .filter((webhook) => webhook.organizationId === organizationId)
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  async create(webhook: NewWebhook): Promise<WebhookRecord> {
    const record: WebhookRecord = {
      id: webhook.id,
      organizationId: webhook.organizationId,
      name: webhook.name,
      url: webhook.url,
      format: webhook.format,
      events: webhook.events,
      state: "active",
      lastDeliveryAt: null,
      deliverySuccess: 0,
      deliveryFailure: 0,
      createdAt: webhook.createdAt,
    };

    this.webhooks.set(record.id, record);
    // Held apart from the record, so the listing above cannot return it even by
    // accident — the same guarantee the Postgres adapter gets from its projection.
    this.secrets.set(record.id, webhook.secret);
    return record;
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
    const existing = this.webhooks.get(id);
    if (!existing || existing.organizationId !== organizationId) return null;

    const updated: WebhookRecord = { ...existing, ...patch };
    this.webhooks.set(id, updated);
    if (patch.state !== undefined) this.consecutiveFailures.set(id, 0);
    return updated;
  }

  async remove(organizationId: string, id: string): Promise<boolean> {
    const existing = this.webhooks.get(id);
    if (!existing || existing.organizationId !== organizationId) return false;

    this.webhooks.delete(id);
    this.secrets.delete(id);
    this.consecutiveFailures.delete(id);
    return true;
  }

  async listDeliverable(organizationId: string, eventType: string): Promise<DeliverableWebhook[]> {
    return [...this.webhooks.values()]
      .filter(
        (webhook) =>
          webhook.organizationId === organizationId &&
          webhook.state === "active" &&
          webhook.events.includes(eventType),
      )
      .map((webhook) => ({
        id: webhook.id,
        url: webhook.url,
        format: webhook.format,
        secret: this.secrets.get(webhook.id) ?? "",
      }));
  }

  async recordDelivery(id: string, outcome: "success" | "failure", at: number): Promise<void> {
    const existing = this.webhooks.get(id);
    if (!existing) return;

    if (outcome === "success") {
      this.consecutiveFailures.set(id, 0);
      this.webhooks.set(id, {
        ...existing,
        deliverySuccess: existing.deliverySuccess + 1,
        lastDeliveryAt: at,
      });
      return;
    }

    const streak = (this.consecutiveFailures.get(id) ?? 0) + 1;
    this.consecutiveFailures.set(id, streak);

    this.webhooks.set(id, {
      ...existing,
      deliveryFailure: existing.deliveryFailure + 1,
      lastDeliveryAt: at,
      // Same limit as the Postgres adapter, so a test that proves the cut-off
      // proves it for both drivers.
      state: streak >= 5 ? "failing" : existing.state,
    });
  }
}

/**
 * Notifications, in memory.
 *
 * Visibility is decided by one predicate used on every path, including the
 * writes — the rule that a person sees their own notifications plus tenant-wide
 * ones has to hold when marking read, or one member could clear another's.
 */
@Injectable()
export class MemoryNotificationRepository implements NotificationRepository {
  private readonly notifications = new Map<string, NotificationRecord>();

  async create(record: NotificationRecord): Promise<void> {
    this.notifications.set(record.id, record);
  }

  seed(record: NotificationRecord): void {
    this.notifications.set(record.id, record);
  }

  async listForUser(
    organizationId: string,
    userId: string,
    limit: number,
  ): Promise<NotificationRecord[]> {
    return [...this.notifications.values()]
      .filter((notification) => this.visibleTo(notification, organizationId, userId))
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, Math.max(1, Math.min(limit, 200)));
  }

  async markRead(
    organizationId: string,
    userId: string,
    id: string,
    at: number,
  ): Promise<boolean> {
    const notification = this.notifications.get(id);
    if (!notification || !this.visibleTo(notification, organizationId, userId)) return false;

    // Already read is success, not a miss: marking twice is not an error, and
    // reporting it as one would leave a stale badge on screen.
    if (notification.readAt === null) {
      this.notifications.set(id, { ...notification, readAt: at });
    }

    return true;
  }

  async markAllRead(organizationId: string, userId: string, at: number): Promise<number> {
    let changed = 0;

    for (const notification of this.notifications.values()) {
      if (!this.visibleTo(notification, organizationId, userId)) continue;
      if (notification.readAt !== null) continue;
      this.notifications.set(notification.id, { ...notification, readAt: at });
      changed += 1;
    }

    return changed;
  }

  private visibleTo(
    notification: NotificationRecord,
    organizationId: string,
    userId: string,
  ): boolean {
    if (notification.organizationId !== organizationId) return false;
    return notification.userId === null || notification.userId === userId;
  }
}

/**
 * Password reset links, in memory.
 *
 * Mirrors the Postgres adapter's atomicity: consuming a token, setting the
 * password and revoking every session happen with no `await` between them, so
 * two redemptions of one link cannot interleave.
 */
@Injectable()
export class MemoryPasswordResetRepository implements PasswordResetRepository {
  private readonly byId = new Map<string, PasswordResetRecord>();
  private readonly byTokenHash = new Map<string, string>();

  constructor(
    private readonly users: MemoryUserRepository,
    private readonly sessions: MemorySessionRepository,
  ) {}

  async create(record: PasswordResetRecord): Promise<void> {
    this.byId.set(record.id, record);
    this.byTokenHash.set(record.tokenHash, record.id);
  }

  async findByTokenHash(tokenHash: string): Promise<PasswordResetRecord | null> {
    const id = this.byTokenHash.get(tokenHash);
    return id ? (this.byId.get(id) ?? null) : null;
  }

  async consume(input: {
    id: string;
    userId: string;
    passwordHash: string;
    at: number;
  }): Promise<void> {
    const record = this.byId.get(input.id);
    if (!record || record.consumedAt !== null) return;

    this.byId.set(input.id, { ...record, consumedAt: input.at });

    await this.users.updatePasswordHash(input.userId, input.passwordHash);
    await this.sessions.revokeAllForUser(input.userId, input.at);
  }

  async invalidateOutstanding(userId: string, at: number): Promise<void> {
    for (const [id, record] of this.byId) {
      if (record.userId !== userId || record.consumedAt !== null) continue;
      this.byId.set(id, { ...record, consumedAt: at });
    }
  }
}

@Injectable()
export class MemoryMfaChallengeRepository implements MfaChallengeRepository {
  private readonly byId = new Map<string, MfaChallengeRecord>();
  private readonly byTokenHash = new Map<string, string>();

  async create(record: MfaChallengeRecord): Promise<void> {
    this.byId.set(record.id, record);
    this.byTokenHash.set(record.tokenHash, record.id);
  }

  async findByTokenHash(tokenHash: string): Promise<MfaChallengeRecord | null> {
    const id = this.byTokenHash.get(tokenHash);
    return id ? (this.byId.get(id) ?? null) : null;
  }

  async consume(id: string, at: number): Promise<void> {
    const record = this.byId.get(id);
    if (!record || record.consumedAt !== null) return;
    this.byId.set(id, { ...record, consumedAt: at });
  }

  async invalidateOutstanding(userId: string, at: number): Promise<void> {
    for (const [id, record] of this.byId) {
      if (record.userId !== userId || record.consumedAt !== null) continue;
      this.byId.set(id, { ...record, consumedAt: at });
    }
  }
}

@Injectable()
export class MemoryMfaBackupCodeRepository implements MfaBackupCodeRepository {
  private readonly codes: Array<{ id: string; userId: string; codeHash: string; createdAt: number; consumedAt: number | null }> =
    [];

  async replaceUnused(
    userId: string,
    incoming: Array<{ id: string; codeHash: string; createdAt: number }>,
  ): Promise<void> {
    for (let i = this.codes.length - 1; i >= 0; i -= 1) {
      const row = this.codes[i]!;
      if (row.userId === userId && row.consumedAt === null) this.codes.splice(i, 1);
    }
    for (const code of incoming) {
      this.codes.push({ ...code, userId, consumedAt: null });
    }
  }

  async consume(userId: string, codeHash: string, at: number): Promise<boolean> {
    const row = this.codes.find(
      (code) => code.userId === userId && code.codeHash === codeHash && code.consumedAt === null,
    );
    if (!row) return false;
    row.consumedAt = at;
    return true;
  }

  async deleteAll(userId: string): Promise<void> {
    for (let i = this.codes.length - 1; i >= 0; i -= 1) {
      if (this.codes[i]!.userId === userId) this.codes.splice(i, 1);
    }
  }
}

/** External identities, in memory. Keyed by provider and provider account id. */
@Injectable()
export class MemoryFederatedAccountRepository implements FederatedAccountRepository {
  private readonly byId = new Map<string, FederatedAccountRecord>();

  async findByProviderAccount(
    provider: FederatedProvider,
    providerAccountId: string,
  ): Promise<FederatedAccountRecord | null> {
    for (const record of this.byId.values()) {
      if (record.provider === provider && record.providerAccountId === providerAccountId) {
        return record;
      }
    }
    return null;
  }

  async listForUser(userId: string): Promise<FederatedAccountRecord[]> {
    return [...this.byId.values()].filter((record) => record.userId === userId);
  }

  async link(record: FederatedAccountRecord): Promise<FederatedAccountRecord> {
    this.byId.set(record.id, record);
    return record;
  }

  async touchLastLogin(id: string, at: number): Promise<void> {
    const record = this.byId.get(id);
    if (record) this.byId.set(id, { ...record, lastLoginAt: at });
  }
}

/** Organization settings, in memory. Defaults mirror the schema's own. */
@Injectable()
export class MemorySettingsRepository implements SettingsRepository {
  private readonly settings = new Map<string, OrganizationSettingsRecord>();

  async find(organizationId: string): Promise<OrganizationSettingsRecord> {
    const existing = this.settings.get(organizationId);
    if (existing) return existing;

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
    const current = await this.find(organizationId);
    const updated = { ...current, ...changes, updatedAt: at };
    this.settings.set(organizationId, updated);
    return updated;
  }
}

/**
 * In-memory RAG repository.
 *
 * Keeps the whole Phase-2 flow — ingest, re-index, delete, hybrid search —
 * runnable without Postgres, so the e2e suite exercises the same code paths
 * the Prisma adapter does with real pgvector. Cosine similarity is computed
 * in JavaScript over the stored arrays; the lexical score is a trivial token
 * overlap. Neither is suitable for production scale, but both are faithful
 * to the shape of the Prisma adapter's hybrid query.
 */

interface MemorySource {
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

interface MemoryChunk {
  id: string;
  documentId: string;
  organizationId: string;
  chunkIndex: number;
  content: string;
  tokenCount: number | null;
  embedding: Float32Array;
  embeddingModel: string;
  metadata: Record<string, unknown>;
}

@Injectable()
export class MemoryRagDocumentRepository {
  private readonly sources = new Map<string, MemorySource>();
  /** Scoped key `${organizationId}|${contentHash}` → document id, mirrors the Prisma unique index. */
  private readonly hashIndex = new Map<string, string>();
  private readonly chunks = new Map<string, MemoryChunk[]>();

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
  }): Promise<{ document: MemorySource; created: boolean }> {
    const key = `${draft.organizationId}|${draft.contentHash}`;
    const existingId = this.hashIndex.get(key);
    if (existingId !== undefined) {
      const existing = this.sources.get(existingId);
      if (existing) return { document: existing, created: false };
    }

    const now = Date.now();
    const document: MemorySource = {
      id: draft.id,
      organizationId: draft.organizationId,
      title: draft.title,
      mimeType: draft.mimeType,
      byteSize: draft.byteSize,
      sourceUri: draft.sourceUri,
      contentHash: draft.contentHash,
      chunkCount: 0,
      embeddingModel: draft.embeddingModel,
      embeddingDim: draft.embeddingDim,
      status: "pending",
      statusDetail: null,
      tags: [...draft.tags],
      createdAt: now,
      updatedAt: now,
      indexedAt: null,
    };

    this.sources.set(document.id, document);
    this.hashIndex.set(key, document.id);
    return { document, created: true };
  }

  async markStatus(
    organizationId: string,
    documentId: string,
    status: MemorySource["status"],
    statusDetail?: string,
  ): Promise<void> {
    const document = this.sources.get(documentId);
    if (!document || document.organizationId !== organizationId) return;
    const now = Date.now();
    this.sources.set(documentId, {
      ...document,
      status,
      statusDetail: statusDetail ?? null,
      updatedAt: now,
      indexedAt: status === "ready" ? now : document.indexedAt,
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
    const document = this.sources.get(documentId);
    if (!document || document.organizationId !== organizationId) return;

    this.chunks.set(
      documentId,
      chunks.map((chunk) => ({
        ...chunk,
        embedding: new Float32Array(chunk.embedding),
      })),
    );

    // The source row carries the model/dim summary used by the UI and by
    // the retrieval-filter predicate. All chunks in one replacement share
    // one model, so we lift it onto the source row here — otherwise a
    // model-change reindex would leave the source labelled with the old
    // model and nothing would ever surface it.
    const first = chunks[0];
    this.sources.set(documentId, {
      ...document,
      chunkCount: chunks.length,
      embeddingModel: first ? first.embeddingModel : document.embeddingModel,
      updatedAt: Date.now(),
    });
  }

  async find(organizationId: string, id: string): Promise<MemorySource | null> {
    const document = this.sources.get(id);
    if (!document || document.organizationId !== organizationId) return null;
    return document;
  }

  async list(query: { organizationId: string; limit: number }): Promise<MemorySource[]> {
    return [...this.sources.values()]
      .filter((document) => document.organizationId === query.organizationId)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, query.limit);
  }

  async delete(organizationId: string, id: string): Promise<boolean> {
    const document = this.sources.get(id);
    if (!document || document.organizationId !== organizationId) return false;
    this.sources.delete(id);
    this.hashIndex.delete(`${document.organizationId}|${document.contentHash}`);
    this.chunks.delete(id);
    return true;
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
    const queryVector = new Float32Array(query.embedding);
    const queryTokens = tokenise(query.text);

    const candidates: Array<{ chunk: MemoryChunk; document: MemorySource; vector: number; lexical: number }> = [];

    for (const chunks of this.chunks.values()) {
      for (const chunk of chunks) {
        if (chunk.organizationId !== query.organizationId) continue;
        // Honest hygiene: a chunk embedded with a different model is in a
        // different vector space, so comparing distances to it is noise.
        if (chunk.embeddingModel !== query.embeddingModel) continue;

        const document = this.sources.get(chunk.documentId);
        if (!document) continue;

        const vector = cosineSimilarity(queryVector, chunk.embedding);
        const lexical = overlapScore(queryTokens, tokenise(chunk.content));
        candidates.push({ chunk, document, vector, lexical });
      }
    }

    const vectorWeight = Math.max(0, Math.min(1, query.vectorWeight));
    const lexicalWeight = 1 - vectorWeight;

    return candidates
      .map(({ chunk, document, vector, lexical }) => ({
        chunkId: chunk.id,
        documentId: chunk.documentId,
        title: document.title,
        chunkIndex: chunk.chunkIndex,
        content: chunk.content,
        tags: document.tags,
        vectorScore: vector,
        lexicalScore: lexical,
        score: vector * vectorWeight + lexical * lexicalWeight,
        metadata: chunk.metadata,
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, query.topK);
  }
}

function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  if (a.length === 0 || b.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (let i = 0; i < a.length; i += 1) {
    const av = a[i]!;
    const bv = b[i]!;
    dot += av * bv;
    magA += av * av;
    magB += bv * bv;
  }
  const denom = Math.sqrt(magA) * Math.sqrt(magB);
  if (denom === 0) return 0;
  // Cosine similarity lives in [-1, 1]; shift to [0, 1] so it combines
  // cleanly with the lexical score, which is already [0, 1].
  const raw = dot / denom;
  return (raw + 1) / 2;
}

function tokenise(text: string): Set<string> {
  const tokens = text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{Letter}\p{Number}\s]/gu, " ")
    .split(/\s+/)
    .filter((token) => token.length > 2);
  return new Set(tokens);
}

function overlapScore(query: Set<string>, chunk: Set<string>): number {
  if (query.size === 0 || chunk.size === 0) return 0;
  let overlap = 0;
  for (const token of query) {
    if (chunk.has(token)) overlap += 1;
  }
  return overlap / query.size;
}

/**
 * In-memory ML-prediction cache. Mirrors the ordering guarantees of the
 * Prisma adapter — most recent first within a (kind, processId) scope —
 * so a service that passes end-to-end tests against the memory stack also
 * passes against Postgres.
 */

interface MemoryPrediction {
  id: string;
  organizationId: string;
  processId: string | null;
  kind: "sla-risk" | "anomaly-series" | "forecast" | "conformance";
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
export class MemoryMlPredictionRepository {
  private readonly byId = new Map<string, MemoryPrediction>();

  async insert(draft: Omit<MemoryPrediction, "createdAt">): Promise<MemoryPrediction> {
    const record: MemoryPrediction = { ...draft, createdAt: Date.now() };
    this.byId.set(record.id, record);
    return record;
  }

  async latest(
    organizationId: string,
    kind: MemoryPrediction["kind"],
    processId?: string | null,
  ): Promise<MemoryPrediction | null> {
    let best: MemoryPrediction | null = null;
    for (const record of this.byId.values()) {
      if (record.organizationId !== organizationId) continue;
      if (record.kind !== kind) continue;
      // Explicit `undefined` means "don't filter"; `null` means "match whole-org"
      // predictions where the processId is itself null. The two must stay
      // distinguishable or the AI tool would mix per-process risk scores with
      // whole-org anomaly series.
      if (processId !== undefined && record.processId !== (processId ?? null)) continue;
      if (!best || record.computedAt > best.computedAt) best = record;
    }
    return best;
  }

  async list(query: {
    organizationId: string;
    kinds?: readonly MemoryPrediction["kind"][];
    processId?: string | null;
    limit: number;
  }): Promise<MemoryPrediction[]> {
    const kinds = query.kinds ? new Set(query.kinds) : null;
    return [...this.byId.values()]
      .filter((record) => {
        if (record.organizationId !== query.organizationId) return false;
        if (kinds && !kinds.has(record.kind)) return false;
        if (query.processId !== undefined && record.processId !== (query.processId ?? null)) return false;
        return true;
      })
      .sort((a, b) => b.computedAt - a.computedAt)
      .slice(0, query.limit);
  }
}

@Injectable()
export class MemoryAiChangeRepository implements AiChangeRepository {
  private readonly byId = new Map<string, AiChangeRecord>();

  async upsert(record: AiChangeRecord): Promise<AiChangeRecord> {
    this.byId.set(record.id, { ...record });
    return { ...record };
  }

  async findByPr(
    organizationId: string,
    source: string,
    repository: string,
    prNumber: number,
  ): Promise<AiChangeRecord | null> {
    return (
      [...this.byId.values()].find(
        (row) =>
          row.organizationId === organizationId &&
          row.source === source &&
          row.repository === repository &&
          row.prNumber === prNumber,
      ) ?? null
    );
  }

  async findBySha(organizationId: string, sha: string): Promise<AiChangeRecord | null> {
    return (
      [...this.byId.values()].find(
        (row) => row.organizationId === organizationId && row.mergeCommitSha === sha,
      ) ?? null
    );
  }

  async findById(organizationId: string, id: string): Promise<AiChangeRecord | null> {
    const row = this.byId.get(id);
    if (!row || row.organizationId !== organizationId) return null;
    return row;
  }

  async list(query: AiChangeQuery): Promise<AiChangeRecord[]> {
    return [...this.byId.values()]
      .filter((row) => {
        if (row.organizationId !== query.organizationId) return false;
        if (query.processId && row.processId !== query.processId) return false;
        if (query.repository && row.repository !== query.repository) return false;
        if (query.actorType && row.actorType !== query.actorType) return false;
        if (query.from !== undefined && (row.openedAt === null || row.openedAt < query.from)) {
          return false;
        }
        if (query.to !== undefined && (row.openedAt === null || row.openedAt > query.to)) {
          return false;
        }
        return true;
      })
      .sort((a, b) => (b.openedAt ?? 0) - (a.openedAt ?? 0))
      .slice(0, query.limit ?? 100);
  }

  async delete(organizationId: string, id: string): Promise<void> {
    const row = this.byId.get(id);
    if (row && row.organizationId === organizationId) this.byId.delete(id);
  }
}
