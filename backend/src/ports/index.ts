import type { Organization } from "../domain/accounts/account";
import type { Baseline, BaselineMetric } from "../domain/detection/baseline";
<<<<<<< HEAD
import type {
  CanonicalEvent,
  EventOutcome,
  EventSeverity,
  ProcessingStatus,
} from "../domain/events/canonical-event";
import type {
  Signal,
  SignalCategory,
  SignalFilters,
  SignalState,
} from "../domain/signals/signal";
import type { Role } from "../domain/identity/permissions";
=======
import type { CanonicalEvent, ProcessingStatus } from "../domain/events/canonical-event";
import type { CurrencyCode } from "../domain/shared/vocabulary";
import type { Signal, SignalFilters } from "../domain/signals/signal";
>>>>>>> origin/main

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
<<<<<<< HEAD
export const PROCESS_CONFIG_REPOSITORY = Symbol("ProcessConfigRepository");
=======
export const ACCOUNT_REPOSITORY = Symbol("AccountRepository");
>>>>>>> origin/main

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
  /** Multi-select variant used by the console's filter bar. */
  processIds?: string[];
  sources?: string[];
  types?: string[];
  outcomes?: EventOutcome[];
  severities?: EventSeverity[];
  /**
   * Free-text match across type, message, correlation id and source.
   *
   * Substring matching, not a ranked index: the console uses it to narrow a
   * visible timeline, and pretending to relevance-rank a filter would be a
   * claim the implementation cannot support.
   */
  search?: string;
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

  /**
   * Every event sharing a correlation id, oldest first.
   *
   * Ordered ascending on purpose: the console renders a correlation group as a
   * trace, and a trace read newest-first tells the story backwards.
   */
  findByCorrelationId(
    organizationId: string,
    correlationId: string,
    limit: number,
  ): Promise<CanonicalEvent[]>;

  /** Resolves the event ids a signal cites as evidence. */
  findByIds(organizationId: string, ids: readonly string[]): Promise<CanonicalEvent[]>;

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

  /**
   * Open-signal counts per category.
   *
   * A dedicated method rather than counting a `list()` result, because that list
   * is bounded at 200 and a count taken from a truncated page is wrong in
   * exactly the situation the count matters most.
   */
  countByCategory(
    organizationId: string,
    states: readonly SignalState[],
  ): Promise<Array<{ category: SignalCategory; count: number }>>;
}

/**
 * Per-process configuration.
 *
 * Everything here is something the platform cannot observe and must be told —
 * who owns a process, which domain it belongs to, what its SLA is. Measured
 * properties (health, throughput, error rate) are never stored here; they are
 * derived from events at read time, so a stale row can never contradict the
 * event log.
 */
export interface ProcessConfigRecord {
  id: string;
  organizationId: string;
  /** Series key, e.g. `process:checkout`. */
  scopeKey: string;
  slug: string;
  displayName: string;
  domain: string;
  owner: string;
  ownerTeam: string;
  description: string;
  businessImpact: number;
  slaTargetMs: number | null;
  costPerFailure: number | null;
  currency: string;
}

export interface ProcessConfigRepository {
  list(organizationId: string): Promise<ProcessConfigRecord[]>;
  findById(organizationId: string, id: string): Promise<ProcessConfigRecord | null>;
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

<<<<<<< HEAD
// ── Identity, access and accountability ─────────────────────────────────────

export const USER_REPOSITORY = Symbol("UserRepository");
export const REFRESH_TOKEN_REPOSITORY = Symbol("RefreshTokenRepository");
export const AUDIT_LOG_REPOSITORY = Symbol("AuditLogRepository");

export type MemberStatus = "active" | "invited" | "suspended";

export interface UserRecord {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
  mfaEnabled: boolean;
  createdAt: number;
  lastActiveAt: number | null;
  disabledAt: number | null;
}

export interface MembershipRecord {
  id: string;
  userId: string;
  organizationId: string;
  role: Role;
  team: string;
  status: MemberStatus;
  joinedAt: number;
}

/** A user joined to their membership of one organization. */
export interface MemberView extends MembershipRecord {
  email: string;
  name: string;
  mfaEnabled: boolean;
  lastActiveAt: number | null;
}

export interface UserRepository {
  /** Lookup is by lower-cased email; the caller normalises. */
  findByEmail(email: string): Promise<UserRecord | null>;
  findById(id: string): Promise<UserRecord | null>;
  /** Every organization this user belongs to, for the workspace switcher. */
  membershipsOf(userId: string): Promise<MembershipRecord[]>;
  membership(userId: string, organizationId: string): Promise<MembershipRecord | null>;
  listMembers(organizationId: string): Promise<MemberView[]>;
  touchLastActive(userId: string, at: number): Promise<void>;
}

export interface RefreshTokenRecord {
  id: string;
  userId: string;
  organizationId: string;
  tokenHash: string;
  familyId: string;
  issuedAt: number;
  expiresAt: number;
  revokedAt: number | null;
}

export interface RefreshTokenRepository {
  create(record: RefreshTokenRecord): Promise<void>;
  findByHash(tokenHash: string): Promise<RefreshTokenRecord | null>;
  revoke(id: string, at: number): Promise<void>;
  /**
   * Revokes every token descended from one login.
   *
   * Called when an already-rotated token is presented, which is the signature of
   * a stolen one. The legitimate holder is logged out too — the correct trade
   * when the alternative is leaving an attacker with a live session.
   */
  revokeFamily(familyId: string, at: number): Promise<void>;
}

export type AuditStatus = "success" | "failure" | "denied";

export interface AuditEntryRecord {
  id: string;
  organizationId: string;
  timestamp: number;
  actorUserId: string | null;
  /** Denormalised so the row stays readable after the account is renamed. */
  actorEmail: string;
  actorName: string;
  action: string;
  resourceType: string;
  resource: string;
  status: AuditStatus;
  ip: string | null;
  userAgent: string | null;
  metadata: Record<string, string>;
}

export interface AuditPage {
  items: AuditEntryRecord[];
  hasMore: boolean;
  nextCursor: string | null;
}

export interface AuditQuery {
  organizationId: string;
  search?: string;
  statuses?: AuditStatus[];
  from?: number;
  to?: number;
  cursor?: string;
  limit?: number;
}

/** Append-only. There is deliberately no update or delete. */
export interface AuditLogRepository {
  append(entry: AuditEntryRecord): Promise<void>;
  list(query: AuditQuery): Promise<AuditPage>;
=======
/** An API credential at the moment it is created, before it has ever been used. */
export interface NewApiKey {
  id: string;
  organizationId: string;
  name: string;
  prefix: string;
  hash: string;
  scopes: string[];
  createdAt: number;
  webhookSecret: string | null;
}

/** Everything a new tenant consists of, written together or not at all. */
export interface AccountDraft {
  organization: Organization;
  apiKey: NewApiKey;
}

/**
 * Outcome of provisioning.
 *
 * A taken slug is an expected result rather than an exception, so it is carried
 * in the return type and the caller has to deal with it. The rejected draft is
 * not echoed back: the caller already holds it, and the *existing* organization
 * belongs to somebody else and must not cross this boundary.
 */
export type AccountCreation =
  | { created: true; organization: Organization }
  | { created: false; conflict: "slug" };

export interface AccountRepository {
  /**
   * Creates an organization together with its first API key.
   *
   * Atomic by contract: an organization with no credential is unreachable, and
   * a credential with no organization authenticates into nothing. Slug
   * uniqueness is decided by the store for the same reason event idempotency is
   * — a read-then-write would race two concurrent signups for the same name.
   */
  createAccount(draft: AccountDraft): Promise<AccountCreation>;
>>>>>>> origin/main
}
