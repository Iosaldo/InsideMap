import { Injectable } from "@nestjs/common";

import { clampLimit, decodeCursor, encodeCursor } from "../pagination";
import { SEVERITY_RANK } from "../../domain/shared/vocabulary";
import type { Organization } from "../../domain/accounts/account";
import type { Baseline, BaselineMetric } from "../../domain/detection/baseline";
import type { CanonicalEvent, ProcessingStatus } from "../../domain/events/canonical-event";
import type {
  Signal,
  SignalCategory,
  SignalFilters,
  SignalState,
} from "../../domain/signals/signal";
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
  EventStream,
  EventWriteResult,
  AuditEntryRecord,
  AuditLogRepository,
  AuditPage,
  AuditQuery,
  MemberView,
  MembershipRecord,
  ProcessConfigRecord,
  ProcessConfigRepository,
  RefreshTokenRecord,
  RefreshTokenRepository,
  SignalRepository,
  StreamMessage,
  UserRecord,
  UserRepository,
} from "../../ports";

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
    return [...this.byId.values()]
      .filter(
        (event) =>
          event.organizationId === organizationId &&
          event.timestamp >= from &&
          event.timestamp <= to &&
          (processId === undefined || processId === null || event.processId === processId),
      )
      .sort((a, b) => a.timestamp - b.timestamp);
  }

  async list(query: EventQuery): Promise<EventPage> {
    const limit = clampLimit(query.limit);
    const cursor = query.cursor ? decodeCursor(query.cursor) : null;

    const search = query.search?.trim().toLowerCase();

    const filtered = [...this.byId.values()]
      .filter((event) => {
        if (event.organizationId !== query.organizationId) return false;
        if (query.from !== undefined && event.timestamp < query.from) return false;
        if (query.to !== undefined && event.timestamp > query.to) return false;
        if (query.processId !== undefined && event.processId !== query.processId) return false;
        if (
          query.processIds?.length &&
          (event.processId === null || !query.processIds.includes(event.processId))
        ) {
          return false;
        }
        if (query.sources?.length && !query.sources.includes(event.source)) return false;
        if (query.types?.length && !query.types.includes(event.eventType)) return false;
        if (query.outcomes?.length && !query.outcomes.includes(event.outcome)) return false;
        if (query.severities?.length && !query.severities.includes(event.severity)) return false;
        if (search) {
          const haystack =
            `${event.eventType} ${event.message} ${event.correlationId ?? ""} ${event.source}`.toLowerCase();
          if (!haystack.includes(search)) return false;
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

  async findByCorrelationId(
    organizationId: string,
    correlationId: string,
    limit: number,
  ): Promise<CanonicalEvent[]> {
    return [...this.byId.values()]
      .filter(
        (event) =>
          event.organizationId === organizationId && event.correlationId === correlationId,
      )
      // Ascending: a correlation group is a trace, and a trace reads forwards.
      .sort((a, b) => a.timestamp - b.timestamp || (a.id < b.id ? -1 : 1))
      .slice(0, clampLimit(limit));
  }

  async findByIds(organizationId: string, ids: readonly string[]): Promise<CanonicalEvent[]> {
    const wanted = new Set(ids);
    return [...this.byId.values()]
      .filter((event) => event.organizationId === organizationId && wanted.has(event.id))
      .sort((a, b) => a.timestamp - b.timestamp);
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

  async countByOrganization(organizationId: string): Promise<number> {
    let count = 0;
    for (const event of this.byId.values()) {
      if (event.organizationId === organizationId) count += 1;
    }
    return count;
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

  async countByCategory(
    organizationId: string,
    states: readonly SignalState[],
  ): Promise<Array<{ category: SignalCategory; count: number }>> {
    const counts = new Map<SignalCategory, number>();

    for (const signal of this.byId.values()) {
      if (signal.organizationId !== organizationId) continue;
      if (states.length > 0 && !states.includes(signal.state)) continue;
      counts.set(signal.category, (counts.get(signal.category) ?? 0) + 1);
    }

    return [...counts.entries()]
      .map(([category, count]) => ({ category, count }))
      .sort((a, b) => b.count - a.count || a.category.localeCompare(b.category));
  }
}

/**
 * Process configuration, in memory.
 *
 * `seed` exists because configuration is written by an operator through a
 * surface that does not exist yet; until it does, tests and the memory driver
 * need a way to put a row in.
 */
@Injectable()
export class MemoryProcessConfigRepository implements ProcessConfigRepository {
  private readonly byId = new Map<string, ProcessConfigRecord>();

  seed(record: ProcessConfigRecord): void {
    this.byId.set(record.id, record);
  }

  async list(organizationId: string): Promise<ProcessConfigRecord[]> {
    return [...this.byId.values()]
      .filter((record) => record.organizationId === organizationId)
      .sort((a, b) => a.displayName.localeCompare(b.displayName));
  }

  async findById(organizationId: string, id: string): Promise<ProcessConfigRecord | null> {
    const record = this.byId.get(id);
    if (!record || record.organizationId !== organizationId) return null;
    return record;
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

  /** Test and diagnostic access to what was discarded and why. */
  deadLetters(): ReadonlyArray<{ message: QueuedMessage; reason: string }> {
    return this.dead;
  }
}

@Injectable()
export class MemoryApiKeyRepository implements ApiKeyRepository {
  private readonly byPrefix = new Map<string, ApiKeyRecord>();

  seed(record: ApiKeyRecord): void {
    this.byPrefix.set(record.prefix, record);
  }

  async findByPrefix(prefix: string): Promise<ApiKeyRecord | null> {
    return this.byPrefix.get(prefix) ?? null;
  }

  async touchLastUsed(id: string, at: number): Promise<void> {
    for (const [prefix, record] of this.byPrefix) {
      if (record.id === id) this.byPrefix.set(prefix, { ...record, lastUsedAt: at });
    }
  }
}

/**
<<<<<<< HEAD
 * Identity, in memory.
 *
 * `seed` exists because there is no self-service signup: accounts are created by
 * the seed script against Postgres, and the memory driver needs the same shape
 * put in from outside.
 */
@Injectable()
export class MemoryUserRepository implements UserRepository {
  private readonly users = new Map<string, UserRecord>();
  private readonly memberships = new Map<string, MembershipRecord>();

  seedUser(record: UserRecord): void {
    this.users.set(record.id, { ...record, email: record.email.toLowerCase() });
  }

  seedMembership(record: MembershipRecord): void {
    this.memberships.set(record.id, record);
  }

  async findByEmail(email: string): Promise<UserRecord | null> {
    const needle = email.toLowerCase();
    return [...this.users.values()].find((user) => user.email === needle) ?? null;
  }

  async findById(id: string): Promise<UserRecord | null> {
    return this.users.get(id) ?? null;
  }

  async membershipsOf(userId: string): Promise<MembershipRecord[]> {
    return [...this.memberships.values()].filter((entry) => entry.userId === userId);
  }

  async membership(userId: string, organizationId: string): Promise<MembershipRecord | null> {
    return (
      [...this.memberships.values()].find(
        (entry) => entry.userId === userId && entry.organizationId === organizationId,
      ) ?? null
    );
  }

  async listMembers(organizationId: string): Promise<MemberView[]> {
    const members: MemberView[] = [];

    for (const entry of this.memberships.values()) {
      if (entry.organizationId !== organizationId) continue;
      const user = this.users.get(entry.userId);
      if (!user) continue;

      members.push({
        ...entry,
        email: user.email,
        name: user.name,
        mfaEnabled: user.mfaEnabled,
        lastActiveAt: user.lastActiveAt,
      });
    }

    return members.sort((a, b) => a.name.localeCompare(b.name));
  }

  async touchLastActive(userId: string, at: number): Promise<void> {
    const user = this.users.get(userId);
    if (user) this.users.set(userId, { ...user, lastActiveAt: at });
  }
}

@Injectable()
export class MemoryRefreshTokenRepository implements RefreshTokenRepository {
  private readonly byId = new Map<string, RefreshTokenRecord>();

  async create(record: RefreshTokenRecord): Promise<void> {
    this.byId.set(record.id, record);
  }

  async findByHash(tokenHash: string): Promise<RefreshTokenRecord | null> {
    return [...this.byId.values()].find((token) => token.tokenHash === tokenHash) ?? null;
  }

  async revoke(id: string, at: number): Promise<void> {
    const token = this.byId.get(id);
    if (token && token.revokedAt === null) this.byId.set(id, { ...token, revokedAt: at });
  }

  async revokeFamily(familyId: string, at: number): Promise<void> {
    for (const [id, token] of this.byId) {
      if (token.familyId === familyId && token.revokedAt === null) {
        this.byId.set(id, { ...token, revokedAt: at });
      }
    }
  }
}

/** Append-only in memory too: the array is only ever pushed to. */
@Injectable()
export class MemoryAuditLogRepository implements AuditLogRepository {
  private readonly entries: AuditEntryRecord[] = [];

  async append(entry: AuditEntryRecord): Promise<void> {
    this.entries.push(entry);
  }

  async list(query: AuditQuery): Promise<AuditPage> {
    const limit = clampLimit(query.limit);
    const cursor = query.cursor ? decodeCursor(query.cursor) : null;
    const search = query.search?.trim().toLowerCase();

    const filtered = this.entries
      .filter((entry) => {
        if (entry.organizationId !== query.organizationId) return false;
        if (query.from !== undefined && entry.timestamp < query.from) return false;
        if (query.to !== undefined && entry.timestamp > query.to) return false;
        if (query.statuses?.length && !query.statuses.includes(entry.status)) return false;
        if (search) {
          const haystack =
            `${entry.action} ${entry.resource} ${entry.resourceType} ${entry.actorEmail} ${entry.actorName}`.toLowerCase();
          if (!haystack.includes(search)) return false;
        }
        return true;
      })
      .sort((a, b) => b.timestamp - a.timestamp || (a.id < b.id ? 1 : -1));

    const start = cursor
      ? filtered.findIndex(
          (entry) =>
            entry.timestamp < cursor.timestamp ||
            (entry.timestamp === cursor.timestamp && entry.id < cursor.id),
        )
      : 0;

    const items = start === -1 ? [] : filtered.slice(start, start + limit);
    const last = items[items.length - 1];
    const hasMore = start !== -1 && start + limit < filtered.length;

    return {
      items,
      hasMore,
      nextCursor: hasMore && last ? encodeCursor({ timestamp: last.timestamp, id: last.id }) : null,
    };
=======
 * In-memory provisioning.
 *
 * Writes through to `MemoryApiKeyRepository` rather than keeping a private copy
 * of the credential, so a key minted here authenticates immediately — the same
 * property the Postgres adapter gets from writing both rows in one transaction.
 * A separate store would make provisioning pass its own tests while producing
 * keys that never worked.
 */
@Injectable()
export class MemoryAccountRepository implements AccountRepository {
  private readonly bySlug = new Map<string, Organization>();

  constructor(private readonly apiKeys: MemoryApiKeyRepository) {}

  async createAccount(draft: AccountDraft): Promise<AccountCreation> {
    if (this.bySlug.has(draft.organization.slug)) return { created: false, conflict: "slug" };

    this.bySlug.set(draft.organization.slug, draft.organization);
    this.apiKeys.seed({
      ...draft.apiKey,
      lastUsedAt: null,
      expiresAt: null,
      revokedAt: null,
    });

    return { created: true, organization: draft.organization };
>>>>>>> origin/main
  }
}
