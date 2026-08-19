import type { Baseline, BaselineMetric } from "../domain/detection/baseline";
import type { CanonicalEvent, ProcessingStatus } from "../domain/events/canonical-event";
import type { CurrencyCode } from "../domain/shared/vocabulary";
import type { Signal, SignalFilters } from "../domain/signals/signal";

/**
 * Ports.
 *
 * Every interaction with the outside world is expressed as an interface here and
 * implemented twice: once against real infrastructure (Postgres, Redis) and once
 * in memory. The in-memory set is not a mock written for convenience — it is a
 * supported adapter that runs the full pipeline, which is what makes the domain
 * testable without provisioning anything and what keeps the infrastructure
 * genuinely replaceable.
 */

export const CLOCK = Symbol("Clock");
export const ID_GENERATOR = Symbol("IdGenerator");
export const EVENT_REPOSITORY = Symbol("EventRepository");
export const SIGNAL_REPOSITORY = Symbol("SignalRepository");
export const BASELINE_STORE = Symbol("BaselineStore");
export const CONDITION_STORE = Symbol("ConditionStore");
export const PROCESS_CONFIG_REPOSITORY = Symbol("ProcessConfigRepository");
export const EVENT_STREAM = Symbol("EventStream");
export const API_KEY_REPOSITORY = Symbol("ApiKeyRepository");

export interface Clock {
  now(): number;
}

export interface IdGenerator {
  /** Returns a sortable, prefixed identifier, e.g. `evt_01HX…`. */
  generate(prefix: string): string;
}

/** Outcome of an idempotent write. */
export interface EventWriteResult {
  event: CanonicalEvent;
  /** False when an event with this idempotency key already existed. */
  created: boolean;
}

export interface EventQuery {
  organizationId: string;
  from?: number;
  to?: number;
  processId?: string;
  sources?: string[];
  /** Opaque cursor; see `encodeCursor`. Cursor pagination only — no offsets. */
  cursor?: string;
  limit?: number;
}

export interface EventPage {
  items: CanonicalEvent[];
  nextCursor: string | null;
  hasMore: boolean;
}

export interface EventRepository {
  /**
   * Inserts an event unless its idempotency key is already present.
   *
   * The uniqueness decision belongs to the store, not the caller: a check
   * followed by an insert is a race, and duplicate webhook deliveries arrive
   * concurrently often enough to lose it.
   */
  insertIfAbsent(event: CanonicalEvent): Promise<EventWriteResult>;

  findById(organizationId: string, id: string): Promise<CanonicalEvent | null>;

  /** Events in a time window, used to build detection windows. */
  findInWindow(
    organizationId: string,
    from: number,
    to: number,
    processId?: string | null,
  ): Promise<CanonicalEvent[]>;

  list(query: EventQuery): Promise<EventPage>;

  markProcessingStatus(
    organizationId: string,
    id: string,
    status: ProcessingStatus,
    error?: string,
  ): Promise<void>;

  countByOrganization(organizationId: string): Promise<number>;
}

export interface SignalRepository {
  upsertByFingerprint(signal: Signal): Promise<Signal>;
  findById(organizationId: string, id: string): Promise<Signal | null>;
  findOpenByScope(organizationId: string, scopeKey: string): Promise<Signal[]>;
  list(organizationId: string, filters: SignalFilters, limit: number): Promise<Signal[]>;
  /** Trailing-30-day occurrence count for a fingerprint, for `recurrence`. */
  countRecurrence(organizationId: string, fingerprint: string, since: number): Promise<number>;
}

export interface BaselineStore {
  load(organizationId: string, scopeKey: string): Promise<Map<BaselineMetric, Baseline>>;
  save(baselines: readonly Baseline[]): Promise<void>;
}

/** Tracks how long a detected condition has been continuously present. */
export interface ConditionRecord {
  organizationId: string;
  fingerprint: string;
  consecutiveHits: number;
  firstSeenAt: number;
  lastSeenAt: number;
}

export interface ConditionStore {
  load(organizationId: string, fingerprints: readonly string[]): Promise<Map<string, ConditionRecord>>;
  save(records: readonly ConditionRecord[]): Promise<void>;
  clear(organizationId: string, fingerprints: readonly string[]): Promise<void>;
}

/**
 * What an organization has told the platform about one of its processes.
 *
 * None of this is observable from events — how much a failure costs and how much
 * a process matters are business facts — so a scope with no row here is
 * evaluated with conservative defaults and reports no currency figure at all.
 */
export interface ProcessConfigRecord {
  organizationId: string;
  /** Series key, e.g. `process:checkout`. */
  scopeKey: string;
  displayName: string;
  /** 0..1 weight of this process in risk scoring. */
  businessImpact: number;
  slaTargetMs: number | null;
  costPerFailure: number | null;
  currency: CurrencyCode;
}

export interface ProcessConfigRepository {
  findByScopeKey(organizationId: string, scopeKey: string): Promise<ProcessConfigRecord | null>;
}

/** A message as delivered by the stream, carrying its redelivery count. */
export interface StreamMessage<T> {
  id: string;
  payload: T;
  /** How many times this message has been delivered without acknowledgement. */
  deliveryCount: number;
}

/**
 * The asynchronous boundary.
 *
 * Modelled on consumer groups with explicit acknowledgement, because at-least-
 * once delivery with a visible redelivery count is what lets the worker apply a
 * retry budget and route exhausted messages to a dead-letter queue instead of
 * looping on a poison message forever.
 */
export interface EventStream {
  publish(payload: unknown): Promise<string>;
  /** Blocks up to `blockMs` for new messages. Returns [] on timeout. */
  consume<T>(count: number, blockMs: number): Promise<StreamMessage<T>[]>;
  acknowledge(messageId: string): Promise<void>;
  /** Moves a message that exhausted its retries out of the main stream. */
  deadLetter(messageId: string, reason: string): Promise<void>;
  depth(): Promise<number>;
  deadLetterDepth(): Promise<number>;
}

/** A stored API credential. The secret itself is never persisted or returned. */
export interface ApiKeyRecord {
  id: string;
  organizationId: string;
  name: string;
  /** Lookup handle — the non-secret leading segment of the presented key. */
  prefix: string;
  /** SHA-256 of the full presented key. */
  hash: string;
  scopes: string[];
  createdAt: number;
  lastUsedAt: number | null;
  expiresAt: number | null;
  revokedAt: number | null;
  /** Per-integration HMAC secret used to verify webhook signatures. */
  webhookSecret: string | null;
}

export interface ApiKeyRepository {
  findByPrefix(prefix: string): Promise<ApiKeyRecord | null>;
  touchLastUsed(id: string, at: number): Promise<void>;
}

export const USER_REPOSITORY = Symbol("UserRepository");
export const SESSION_REPOSITORY = Symbol("SessionRepository");
export const AUDIT_LOG = Symbol("AuditLog");

export type AccountStatus = "active" | "invited" | "suspended";

/** A person. Global, because one human can belong to several organizations. */
export interface UserRecord {
  id: string;
  email: string;
  name: string;
  /** Encoded scrypt hash; see `PasswordService`. */
  passwordHash: string;
  status: AccountStatus;
  mfaEnabled: boolean;
  avatarTone: number;
  lastActiveAt: number | null;
  createdAt: number;
}

/** A person's role inside one organization. The only place a role is recorded. */
export interface MembershipRecord {
  id: string;
  organizationId: string;
  userId: string;
  role: string;
  team: string | null;
  status: AccountStatus;
  joinedAt: number | null;
  revokedAt: number | null;
}

export interface UserRepository {
  findById(id: string): Promise<UserRecord | null>;
  /** Lookup is case-insensitive; addresses are stored lowercased. */
  findByEmail(email: string): Promise<UserRecord | null>;
  create(user: UserRecord): Promise<UserRecord>;
  updatePasswordHash(id: string, passwordHash: string): Promise<void>;
  touchLastActive(id: string, at: number): Promise<void>;
  /** Returns null for a membership that is revoked or absent — both are "no access". */
  findMembership(userId: string, organizationId: string): Promise<MembershipRecord | null>;
  listMemberships(userId: string): Promise<MembershipRecord[]>;
  upsertMembership(membership: MembershipRecord): Promise<MembershipRecord>;
}

export interface SessionRecord {
  id: string;
  userId: string;
  organizationId: string;
  /** Keyed digest of the refresh token. The token itself is never stored. */
  refreshTokenHash: string;
  ip: string | null;
  userAgent: string | null;
  createdAt: number;
  lastUsedAt: number;
  expiresAt: number;
  revokedAt: number | null;
  /** Set when this session was rotated away, so a replay is recognisable. */
  rotatedToId: string | null;
}

export interface SessionRepository {
  create(session: SessionRecord): Promise<SessionRecord>;
  findByRefreshHash(hash: string): Promise<SessionRecord | null>;
  findById(id: string): Promise<SessionRecord | null>;
  revoke(id: string, at: number): Promise<void>;
  /** Used on refresh-token reuse, where the safe assumption is theft. */
  revokeAllForUser(userId: string, at: number): Promise<void>;
  markRotated(id: string, rotatedToId: string, at: number): Promise<void>;
}

export interface AuditEntry {
  id: string;
  /** Null when the attempt never resolved to a tenant, e.g. a failed sign-in. */
  organizationId: string | null;
  actorUserId: string | null;
  actorApiKeyId: string | null;
  actorEmail: string | null;
  actorName: string;
  action: string;
  resourceType: string;
  resourceId: string | null;
  status: "success" | "failure" | "denied";
  ip: string | null;
  userAgent: string | null;
  requestId: string | null;
  metadata: Record<string, string>;
  occurredAt: number;
}

/**
 * Append-only audit trail.
 *
 * Writes must never fail a request: an audit sink that can take the API down
 * with it is a liability, so implementations swallow their own errors and log
 * them. Denied attempts are recorded as well as successful ones — the log is
 * most useful for the requests that did not go through.
 */
export interface AuditLog {
  record(entry: AuditEntry): Promise<void>;
  list(organizationId: string, limit: number): Promise<AuditEntry[]>;
}
