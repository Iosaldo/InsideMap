import type { Organization } from "../domain/accounts/account";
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
export const ACCOUNT_REPOSITORY = Symbol("AccountRepository");
export const SESSION_REPOSITORY = Symbol("SessionRepository");
export const USER_REPOSITORY = Symbol("UserRepository");
export const AUDIT_LOG = Symbol("AuditLog");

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

export type UserStatus = "active" | "suspended" | "invited";
export type MembershipStatus = "active" | "revoked";
export type MembershipRole = "admin" | "operator" | "viewer";

export interface UserRecord {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
  status: UserStatus;
  mfaEnabled: boolean;
  avatarTone: number;
  lastActiveAt: number | null;
  createdAt: number;
}

export interface MembershipRecord {
  id: string;
  organizationId: string;
  userId: string;
  role: MembershipRole;
  team: string | null;
  status: MembershipStatus;
  joinedAt: number;
  revokedAt: number | null;
}

export interface UserRepository {
  findByEmail(email: string): Promise<UserRecord | null>;
  findById(id: string): Promise<UserRecord | null>;
  updatePasswordHash(id: string, hash: string): Promise<void>;
  findMembership(userId: string, organizationId: string): Promise<MembershipRecord | null>;
  listMemberships(userId: string): Promise<MembershipRecord[]>;
  upsertMembership(record: MembershipRecord): Promise<void>;
  touchLastActive(id: string, at: number): Promise<void>;
  create(record: UserRecord): Promise<void>;
}

export interface SessionRecord {
  id: string;
  userId: string;
  organizationId: string;
  refreshTokenHash: string;
  ip: string | null;
  userAgent: string | null;
  createdAt: number;
  lastUsedAt: number;
  expiresAt: number;
  revokedAt: number | null;
  rotatedToId: string | null;
}

export interface SessionRepository {
  create(record: SessionRecord): Promise<void>;
  findById(id: string): Promise<SessionRecord | null>;
  findByRefreshHash(hash: string): Promise<SessionRecord | null>;
  revoke(id: string, at: number): Promise<void>;
  revokeAllForUser(userId: string, at: number): Promise<void>;
  markRotated(id: string, nextId: string, at: number): Promise<void>;
}

export interface AuditEntry {
  id: string;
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

export interface AuditLog {
  record(entry: AuditEntry): Promise<void>;
}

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
}
