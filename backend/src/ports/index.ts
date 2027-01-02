import type { Organization, Plan } from "../domain/accounts/account";
import type { Baseline, BaselineMetric } from "../domain/detection/baseline";
import type { ActorType } from "../domain/events/actor";
import type { CanonicalEvent, ProcessingStatus } from "../domain/events/canonical-event";
import type { AiChangeRecord } from "../domain/ai-changes/ai-change";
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

/**
 * Hard cap on events loaded for one detection window.
 *
 * A 10k-row `take` is a memory limit dressed as a query limit. Detection still
 * sees a complete window for normal traffic; a pathological burst is truncated
 * to the most recent events rather than OOM'd.
 */
export const DETECTION_WINDOW_EVENT_LIMIT = 2_000;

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
export const EMAIL_VERIFICATION_REPOSITORY = Symbol("EmailVerificationRepository");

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

/** A pending event the recovery sweep may re-enqueue. */
export interface StalePendingEvent {
  organizationId: string;
  eventId: string;
  scopeKey: string;
}

export interface EventQuery {
  organizationId: string;
  from?: number;
  to?: number;
  processId?: string;
  sources?: string[];
  /**
   * GitHub branch/tag names stored on `metadata.ref`. Matched exactly.
   * Filtered in-query against JSON — no extra index; the existing org+time
   * keyset still bounds the scan.
   */
  refs?: string[];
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

  /**
   * Events in a time window, used to build detection windows.
   *
   * Always capped at `DETECTION_WINDOW_EVENT_LIMIT`, newest first then reversed
   * to chronological order. A burst larger than the cap is truncated rather than
   * pulled wholesale into memory.
   */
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

  /**
   * Atomically moves an event into `processing` if its current status is one of
   * `from`. Returns true when this caller won the transition — the other loser
   * must skip, which is what stops two consumers from evaluating one event.
   */
  claimForProcessing(
    organizationId: string,
    id: string,
    from: readonly ProcessingStatus[],
  ): Promise<boolean>;

  /**
   * Events still pending whose receipt is strictly older than `beforeMs`.
   *
   * Cross-tenant on purpose: the recovery sweep cannot name one organization
   * up front. Postgres implementations must not set `rls_bypass` for the event
   * reads — they list organization ids through the audited SECURITY DEFINER
   * function, then set `app.organization_id` per tenant. Memory implementations
   * scan in-process.
   */
  listStalePending(beforeMs: number, limit: number): Promise<StalePendingEvent[]>;

  /**
   * Cheap backlog snapshot for health. Counts and an oldest timestamp only —
   * never identities. Postgres uses a SECURITY DEFINER aggregate, not
   * `rls_bypass`.
   */
  pendingBacklog(): Promise<{ pendingCount: number; oldestReceivedAt: number | null }>;

  countByOrganization(organizationId: string): Promise<number>;

  /** Whether this tenant has ever stored an event. Cheaper than COUNT(*). */
  hasAny(organizationId: string): Promise<boolean>;

  /**
   * Events whose platform receipt instant falls in `[fromMs, toMs)`.
   *
   * Used for monthly usage display. The quota limiter is a separate Redis
   * counter; this is the durable log.
   */
  countReceivedBetween(organizationId: string, fromMs: number, toMs: number): Promise<number>;

  /** Hard-deletes events whose source timestamp is strictly before `beforeMs`. */
  deleteOlderThan(organizationId: string, beforeMs: number): Promise<number>;

  /**
   * Most recent event timestamp per process, keyed by `processId`.
   *
   * Exists to separate "never reported" from "stopped reporting" without a
   * query per process. A process absent from the result has never produced an
   * event; one present with an old timestamp had a collector that stopped, and
   * the two must not be shown to an operator as the same thing.
   */
  lastEventAtByProcess(
    organizationId: string,
    processIds: readonly string[],
  ): Promise<Map<string, number>>;

  /**
   * Delivery totals per source over a window, aggregated by the store.
   *
   * Exists because the caller used to page a bounded slice of events and count
   * them in memory, which silently reported wrong figures for any tenant busier
   * than the page size — the integrations most worth watching were exactly the
   * ones whose metrics were wrong. Counting belongs to the database: it is one
   * indexed scan regardless of volume, and it cannot be quietly truncated.
   */
  deliveryStatsBySource(
    organizationId: string,
    from: number,
    to: number,
  ): Promise<DeliveryStatsBySource[]>;
}

/** One source's observed deliveries over a window. */
export interface DeliveryStatsBySource {
  source: string;
  total: number;
  /**
   * Deliveries the pipeline itself failed to process.
   *
   * `processingStatus = failed`, which is also how dead-lettered events appear
   * on the record. A business outcome of `failure` is not this: that is a
   * successful delivery of a failed unit of work.
   */
  failures: number;
  /**
   * Deliveries whose business outcome was `failure` or `timeout`.
   *
   * Detectors still reason over those outcomes. They must not inflate the
   * integration error rate.
   */
  businessFailures: number;
  /** Mean ingestion lag in milliseconds, never negative. Zero when unmeasured. */
  avgLagMs: number;
  /** Most recent source-reported timestamp seen in the window. */
  lastEventAt: number;
}

export interface SignalRepository {
  upsertByFingerprint(signal: Signal): Promise<Signal>;
  findById(organizationId: string, id: string): Promise<Signal | null>;
  findOpenByScope(organizationId: string, scopeKey: string): Promise<Signal[]>;
  findOpenByFingerprint(organizationId: string, fingerprint: string): Promise<Signal | null>;
  list(organizationId: string, filters: SignalFilters, limit: number): Promise<Signal[]>;
  /** Trailing-30-day occurrence count for a fingerprint, for `recurrence`. */
  countRecurrence(organizationId: string, fingerprint: string, since: number): Promise<number>;

  /** Hard-deletes signals whose last observation is strictly before `beforeMs`. */
  deleteOlderThan(organizationId: string, beforeMs: number): Promise<number>;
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
  /**
   * How much history detection considers for this scope. Null uses the default.
   *
   * Configured rather than fixed because the right window is a property of the
   * traffic: a payment stream says something meaningful in five minutes, a CI
   * pipeline produces nothing measurable in less than hours.
   */
  detectionWindowMs: number | null;
}

export interface ProcessConfigRepository {
  findByScopeKey(organizationId: string, scopeKey: string): Promise<ProcessConfigRecord | null>;
}

export const PROCESS_REPOSITORY = Symbol("ProcessRepository");

export type ProcessEnvironment = "production" | "staging" | "development";

export type ProcessStage =
  | "ingest"
  | "validate"
  | "authorize"
  | "execute"
  | "settle"
  | "notify"
  | "complete";

export type DependencyKind =
  | "database"
  | "external-api"
  | "internal-service"
  | "queue"
  | "cache";

/**
 * A process as the organization declared it.
 *
 * Everything here is authored. Nothing measured lives on this record — health,
 * latency and throughput are computed from events at read time, which is why
 * `ProcessConfig` has no columns for them. A stored metric is a cache with no
 * invalidation story, and in an operations product a stale number is worse than
 * an absent one.
 */
export interface ProcessRecord {
  id: string;
  organizationId: string;
  /** Series key, e.g. `process:checkout`. Joins this row to its events. */
  scopeKey: string;
  displayName: string;
  slug: string;
  description: string | null;
  domain: string | null;
  ownerUserId: string | null;
  ownerTeam: string | null;
  environment: ProcessEnvironment;
  businessImpact: number;
  slaTargetMs: number | null;
  costPerFailure: number | null;
  currency: CurrencyCode;
  /** Soft retirement. An archived process keeps its events and signals. */
  archivedAt: number | null;
  createdAt: number;
}

/** A step in the authored process map. Position is stored because the layout is drawn, not computed. */
export interface ProcessNodeRecord {
  nodeKey: string;
  label: string;
  stage: ProcessStage;
  /** Series key this node's events are matched against. Null while unmapped. */
  scopeKey: string | null;
  positionX: number;
  positionY: number;
  width: number;
  height: number;
  external: boolean;
}

export interface ProcessEdgeRecord {
  edgeKey: string;
  sourceNodeKey: string;
  targetNodeKey: string;
  label: string | null;
  /** Fraction of items taking this branch at a conditional split, 0..1. */
  branchShare: number | null;
}

export interface ProcessDependencyRecord {
  id: string;
  name: string;
  kind: DependencyKind;
  reference: string | null;
}

/**
 * A process the platform provisions on an organization's behalf.
 *
 * Only connecting a source creates one of these. Everything an operator would
 * have to *decide* — business impact, SLA target, cost of a failure — is absent
 * on purpose: those are organizational facts the platform cannot observe, and a
 * provisioned process that guessed them would put invented numbers in front of
 * somebody making a decision.
 */
export interface ProvisionedProcess {
  id: string;
  organizationId: string;
  scopeKey: string;
  displayName: string;
  slug: string;
  description: string | null;
  /** How much history detection considers for this scope. Null uses the default. */
  detectionWindowMs: number | null;
  createdAt: number;
}

export interface ProcessRepository {
  /** Active processes for a tenant. Archived ones are excluded unless asked for. */
  list(organizationId: string, options?: { includeArchived?: boolean }): Promise<ProcessRecord[]>;

  /**
   * Creates the process a connected source feeds, or returns the existing one.
   *
   * Idempotent by `(organizationId, scopeKey)`: reconnecting a repository, or
   * two operators connecting it at once, must converge on one process rather
   * than racing into a duplicate or a unique-constraint error. An existing row
   * is returned untouched — whatever an operator has since configured on it
   * outranks anything this would provision.
   */
  provisionForScope(record: ProvisionedProcess): Promise<ProcessRecord>;

  /**
   * Records that an integration feeds a process.
   *
   * This is the join `mappedProcessIds` reads and nothing has ever written, so
   * the "Feeds" badges on an integration card have always been empty.
   */
  linkIntegration(processConfigId: string, integrationId: string): Promise<void>;

  /**
   * Resolves by id or by slug, always within the tenant.
   *
   * Both are accepted because the console routes on the slug while everything
   * internal refers to the id. The `organizationId` argument is not optional
   * anywhere in this interface: an object lookup that can be called without a
   * tenant is a broken-object-level-authorization bug waiting for a caller to
   * forget.
   */
  find(organizationId: string, idOrSlug: string): Promise<ProcessRecord | null>;

  /** Distinct non-null domains, for the console's filter list. */
  listDomains(organizationId: string): Promise<string[]>;

  graph(
    organizationId: string,
    processConfigId: string,
  ): Promise<{ nodes: ProcessNodeRecord[]; edges: ProcessEdgeRecord[] }>;

  listDependencies(
    organizationId: string,
    processConfigId: string,
  ): Promise<ProcessDependencyRecord[]>;

  /**
   * Open recommendation counts, keyed by process id.
   *
   * Batched rather than per-process because the list endpoint needs one number
   * for every row, and asking per row is the N+1 that turns a fifty-process
   * tenant into fifty-one queries.
   */
  countOpenRecommendations(
    organizationId: string,
    processConfigIds: readonly string[],
  ): Promise<Map<string, number>>;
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
  /**
   * Claims idle PEL entries so another consumer can finish what a crashed one
   * started. Redis: XAUTOCLAIM. Memory: releases claims past the visibility
   * timeout. Does not hydrate payloads — `consume` both claims and returns them.
   */
  reclaimStale(count: number): Promise<number>;
  /** Consumer-group pending count (PEL). Cheap; used by health. */
  pendingCount(): Promise<number>;
  /**
   * Event ids currently in the stream (including PEL), bounded. Reconciliation
   * uses this to avoid re-XADD'ing a message that is merely slow.
   */
  queuedEventIds(limit: number): Promise<Set<string>>;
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
  /**
   * The secret rotation replaced. Verifiers try it after the current one, only
   * while `webhookSecretPreviousExpiresAt` is still in the future.
   */
  webhookSecretPrevious: string | null;
  webhookSecretPreviousExpiresAt: number | null;
  /**
   * The integration this credential authenticates deliveries for.
   *
   * Null for a first-party key — one minted for `POST /events` rather than for a
   * provider — which has no lifecycle to enforce. Carried on the record so the
   * webhook guard learns the integration's state from the query it already runs,
   * rather than paying a second round trip on every delivery.
   *
   * Populated by `findByPrefix` only. `listForOrganization` leaves it null: a
   * management listing has no use for it.
   */
  integration: {
    id: string;
    state: IntegrationState;
    /** Which connector this is, so ingestion can apply its correlation rules. */
    vendor: string;
    /** The resource it reads from — a repository. Null before one is chosen. */
    externalId: string | null;
  } | null;
}

export interface ApiKeyRepository {
  findByPrefix(prefix: string): Promise<ApiKeyRecord | null>;
  touchLastUsed(id: string, at: number): Promise<void>;

  /**
   * Credentials belonging to one organization.
   *
   * Implementations must not return `webhookSecret` or `webhookSecretPrevious`
   * populated here — the listing is for a management screen, and the only code
   * that needs the secret is the webhook guard, which looks a key up by prefix.
   */
  listForOrganization(organizationId: string): Promise<ApiKeyRecord[]>;
}

export const WEBHOOK_REPOSITORY = Symbol("WebhookRepository");

export type WebhookState = "active" | "paused" | "failing";

/** Outbound delivery target. The signing secret is never part of this record. */
export interface WebhookRecord {
  /** Human label, so a list of URLs is readable. */
  name: string;
  format: WebhookFormat;
  id: string;
  organizationId: string;
  /**
   * Full destination. Repository-internal: listings and HTTP responses use
   * `urlHost` instead, because the path of a Slack or Teams incoming-webhook
   * URL is itself the credential.
   */
  url: string;
  events: string[];
  state: WebhookState;
  lastDeliveryAt: number | null;
  deliverySuccess: number;
  deliveryFailure: number;
  createdAt: number;
}

/**
 * What a management screen may see.
 *
 * The path is gone: `urlHost` is enough to recognise an endpoint, and returning
 * the rest would put a working Slack/Teams credential on every list response.
 */
export type WebhookView = Omit<WebhookRecord, "url"> & { urlHost: string };

/** How a delivery is shaped for its destination. See `WebhookFormat` in the schema. */
export type WebhookFormat = "generic" | "slack" | "teams";

/** A destination at the moment it is created, with the secret it will sign with. */
export interface NewWebhook {
  id: string;
  organizationId: string;
  name: string;
  url: string;
  format: WebhookFormat;
  events: string[];
  secret: string;
  createdAt: number;
}

export interface WebhookRepository {
  listForOrganization(organizationId: string): Promise<WebhookRecord[]>;

  create(webhook: NewWebhook): Promise<WebhookRecord>;

  /** Returns null when the destination is not in this organization. */
  update(
    organizationId: string,
    id: string,
    patch: { name?: string; url?: string; format?: WebhookFormat; events?: string[]; state?: WebhookState },
  ): Promise<WebhookRecord | null>;

  remove(organizationId: string, id: string): Promise<boolean>;

  /**
   * Destinations that should receive an event of this type, with their secrets.
   *
   * The only read path that returns secret material, and it exists because
   * signing a delivery requires it. Nothing else may call this — the listing
   * above is what a management screen gets.
   */
  listDeliverable(organizationId: string, eventType: string): Promise<DeliverableWebhook[]>;

  /**
   * Records the outcome of a delivery attempt.
   *
   * Moves the destination to `failing` once failures accumulate, which is what
   * that state is for: an endpoint nobody is maintaining should be visibly
   * broken rather than silently swallowing every signal.
   */
  recordDelivery(id: string, outcome: "success" | "failure", at: number): Promise<void>;
}

/** A destination and the secret to sign with. Never leaves the dispatcher. */
export interface DeliverableWebhook {
  id: string;
  url: string;
  format: WebhookFormat;
  secret: string;
}

export const NOTIFICATION_REPOSITORY = Symbol("NotificationRepository");

export type NotificationKind =
  | "critical-signal"
  | "recommendation"
  | "simulation-complete"
  | "integration-failure"
  | "sla-risk"
  | "system-alert";

export interface NotificationRecord {
  id: string;
  organizationId: string;
  /** Null when the notification is addressed to the whole tenant. */
  userId: string | null;
  kind: NotificationKind;
  title: string;
  body: string;
  href: string;
  readAt: number | null;
  createdAt: number;
}

export interface NotificationRepository {
  /**
   * Raises a notification.
   *
   * Only the platform calls this — there is no route behind it, deliberately:
   * an endpoint that let a client post one would let any member fabricate an
   * alert that looks like it came from detection.
   */
  create(record: NotificationRecord): Promise<void>;

  /** A person's notifications: those addressed to them, plus tenant-wide ones. */
  listForUser(organizationId: string, userId: string, limit: number): Promise<NotificationRecord[]>;

  /** Returns false when the notification is not visible to this user. */
  markRead(organizationId: string, userId: string, id: string, at: number): Promise<boolean>;

  /** Marks every unread notification visible to this user. Returns how many changed. */
  markAllRead(organizationId: string, userId: string, at: number): Promise<number>;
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

/** The person a new tenant belongs to, written with it. */
export interface NewOwner {
  userId: string;
  membershipId: string;
  email: string;
  name: string;
  passwordHash: string;
  avatarTone: number;
  createdAt: number;
}

/**
 * Everything a new tenant consists of, written together or not at all.
 *
 * The owner is part of the draft rather than a follow-up write, and that is the
 * whole point: an organization with a key but no member is reachable by machine
 * and by nobody else — the console cannot authenticate into it at all, because
 * every session is resolved through a membership. Provisioning that state and
 * calling it an account is what this type exists to prevent.
 */
export interface AccountDraft {
  organization: Organization;
  apiKey: NewApiKey;
  owner: NewOwner;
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
  /**
   * Two ways to lose the race, and they are not interchangeable: a taken slug
   * invites the caller to pick another name, while a taken email means the
   * person already has an account and should sign in instead.
   */
  | { created: false; conflict: "slug" | "email" };

export interface AccountRepository {
  /**
   * Creates an organization together with its first API key and its owner.
   *
   * Atomic by contract: an organization with no credential is unreachable, a
   * credential with no organization authenticates into nothing, and an
   * organization with no member is a tenant no person can sign into. Uniqueness
   * of the slug and of the owner's address is decided by the store for the same
   * reason event idempotency is — a read-then-write would race two concurrent
   * signups.
   */
  createAccount(draft: AccountDraft): Promise<AccountCreation>;

  /**
   * The organization a session belongs to.
   *
   * Needed because a session knows its tenant by id, and every screen that
   * names the workspace needs more than an id — without this the console fell
   * back to a mock list and cheerfully showed a different company's name to
   * someone who had just created their own.
   */
  findOrganizationById(id: string): Promise<Organization | null>;

  updatePlan(organizationId: string, plan: Plan): Promise<void>;

  /** Every tenant id, for jobs that must visit each organization (retention). */
  listOrganizationIds(): Promise<string[]>;
}

/** A one-time link proving control of an email address. */
export interface EmailVerificationRecord {
  id: string;
  userId: string;
  /** SHA-256 of the token in the link; the token itself is never stored. */
  tokenHash: string;
  email: string;
  createdAt: number;
  expiresAt: number;
  consumedAt: number | null;
}

export interface EmailVerificationRepository {
  create(record: EmailVerificationRecord): Promise<void>;
  findByTokenHash(tokenHash: string): Promise<EmailVerificationRecord | null>;
  /**
   * Redeems a token and marks the address verified, together.
   *
   * One write, so a token cannot be spent without the verification landing, and
   * a verification cannot land without the token being spent.
   */
  consume(id: string, userId: string, at: number): Promise<void>;
  /** Invalidates outstanding links for a user, e.g. when a new one is issued. */
  invalidateOutstanding(userId: string, at: number): Promise<void>;
}

// ── restored after a merge dropped them ─────────────────────────────────────
//
// Identity — users, memberships, sessions and the audit trail — was removed
// from this file when two branches were merged, while the code depending on it
// stayed. Nothing compiled and nothing could authenticate.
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
  /** When the address was proven. Null means unproven, not untrusted. */
  emailVerifiedAt: number | null;
  lastActiveAt: number | null;
  createdAt: number;
}

/** TOTP state. Ciphertexts, never the secret in the clear. */
export interface UserMfaRecord {
  userId: string;
  enabled: boolean;
  secretEncrypted: string | null;
  pendingSecretEncrypted: string | null;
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
  markEmailVerified(id: string, at: number): Promise<void>;
  /** Turns an accepted invitation into a live account and its pending memberships into live ones. */
  activateInvited(id: string, at: number): Promise<void>;

  /**
   * TOTP material for one person. Secrets stay off `UserRecord` so listing
   * members cannot accidentally serialise them.
   */
  findMfa(userId: string): Promise<UserMfaRecord | null>;
  setMfaPendingSecret(userId: string, encrypted: string | null): Promise<void>;
  /** Promotes the pending secret to the live one and sets `mfaEnabled`. */
  confirmMfa(userId: string, secretEncrypted: string): Promise<void>;
  disableMfa(userId: string): Promise<void>;

  /** Returns null for a membership that is revoked or absent — both are "no access". */
  findMembership(userId: string, organizationId: string): Promise<MembershipRecord | null>;
  listMemberships(userId: string): Promise<MembershipRecord[]>;

  /**
   * Everyone with a live membership in one organization, with their user record.
   *
   * Returned together rather than as ids to be resolved one by one: the team
   * page needs a name and an email for every row, and fetching them per member
   * is the N+1 that makes a fifty-person tenant fifty-one queries.
   */
  listOrganizationMembers(
    organizationId: string,
  ): Promise<Array<{ user: UserRecord; membership: MembershipRecord }>>;
  upsertMembership(membership: MembershipRecord): Promise<MembershipRecord>;

  /**
   * Adds somebody to an organization.
   *
   * Two cases, one operation. An address nobody has yet gets a user row in the
   * `invited` state — no password, so the account cannot be signed into until
   * one is set. An address that already has an account gets only a membership,
   * because a person may legitimately belong to several organizations and
   * creating a second user for them would split their identity in half.
   *
   * Returns null when the person already holds a live membership here; that is
   * not an error the caller should retry, it is a conflict to report.
   */
  inviteMember(input: {
    organizationId: string;
    email: string;
    name: string;
    role: string;
    team: string | null;
    userId: string;
    membershipId: string;
    at: number;
  }): Promise<{ user: UserRecord; membership: MembershipRecord } | null>;

  /** Changes a role. Null when there is no live membership to change. */
  updateMembershipRole(
    organizationId: string,
    userId: string,
    role: string,
  ): Promise<MembershipRecord | null>;

  /**
   * Revokes access, softly.
   *
   * The row stays so the audit trail still resolves who held what. False when
   * there was no live membership to revoke.
   */
  revokeMembership(organizationId: string, userId: string, at: number): Promise<boolean>;

  /**
   * How many live owners the organization has.
   *
   * Exists for one rule: an organization must never be left without an owner,
   * because nobody would then be able to manage members, billing or
   * integrations — a state no support call can fix from outside.
   */
  countActiveOwners(organizationId: string): Promise<number>;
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
  /**
   * Successor refresh token, kept only for the reuse-grace window.
   *
   * Two console instances that share a cookie will present the spent token
   * within seconds of each other. Serving them the same successor is a retry,
   * not theft. After `graceExpiresAt` a replay is still treated as compromise.
   */
  graceRefreshToken: string | null;
  graceExpiresAt: number | null;
}

export interface SessionRepository {
  create(session: SessionRecord): Promise<SessionRecord>;
  findByRefreshHash(hash: string): Promise<SessionRecord | null>;
  findById(id: string): Promise<SessionRecord | null>;
  revoke(id: string, at: number): Promise<void>;
  /** Used on refresh-token reuse, where the safe assumption is theft. */
  revokeAllForUser(userId: string, at: number): Promise<void>;
  /**
   * Cuts sessions for one tenant only.
   *
   * Turning on `requireMfa` must not sign the person out of a different
   * organization that does not require a second factor.
   */
  revokeAllForUserInOrganization(userId: string, organizationId: string, at: number): Promise<void>;
  markRotated(
    id: string,
    rotatedToId: string,
    at: number,
    successorRefreshToken: string,
    graceExpiresAt: number,
  ): Promise<void>;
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
export interface AuditFilters {
  search?: string;
  actions?: string[];
  statuses?: Array<AuditEntry["status"]>;
  actorUserId?: string;
  from?: number;
  to?: number;
}

export interface AuditPage {
  items: AuditEntry[];
  /** Total matching the filters, so the console can say "of 4,182". */
  total: number;
  nextCursor: string | null;
  hasMore: boolean;
}

export interface AuditLog {
  record(entry: AuditEntry): Promise<void>;
  list(organizationId: string, limit: number): Promise<AuditEntry[]>;

  /**
   * A filtered page of the trail.
   *
   * There is deliberately no update or delete on this interface. The log is
   * append-only, and the way to keep it that way is for no code path to exist
   * that could edit it — not a permission check that someone can later relax.
   */
  page(
    organizationId: string,
    filters: AuditFilters,
    limit: number,
    cursor?: string,
  ): Promise<AuditPage>;
}

export const RECOMMENDATION_REPOSITORY = Symbol("RecommendationRepository");

export type RecommendationStatus =
  | "proposed"
  | "under-review"
  | "approved"
  | "rejected"
  | "implemented";

export type DecisionAction = "approved" | "rejected" | "review-requested" | "commented";

export type Level = "low" | "medium" | "high";
export type RiskLevel = "low" | "medium" | "high" | "critical";

export interface ProjectedMetricRecord {
  key: string;
  label: string;
  unit: string;
  current: number;
  /**
   * The forecast, and the band around it.
   *
   * `uncertainty` is not optional. A projection rendered as a single number is
   * read as a measurement, and the difference between "latency will be 412ms"
   * and "latency will be 360–480ms" is the difference between a claim this
   * product can support and one it cannot.
   */
  projected: number;
  uncertainty: number;
  polarity: "higher-is-better" | "lower-is-better" | "neutral";
}

export interface RecommendationStepRecord {
  order: number;
  title: string;
  detail: string;
  owner: string | null;
  estimate: string | null;
}

export interface RecommendationRiskRecord {
  id: string;
  statement: string;
  likelihood: RiskLevel;
  mitigation: string;
}

export interface DecisionRecord {
  at: number;
  by: string;
  action: DecisionAction;
  note: string | null;
}

export interface RecommendationRecord {
  id: string;
  organizationId: string;
  processConfigId: string | null;
  processName: string;
  title: string;
  category: string;
  status: RecommendationStatus;
  impact: Level;
  effort: Level;
  risk: RiskLevel;
  confidence: number;
  /** Expected relative improvement as a range, because it is a forecast. */
  improvementRange: [number, number];
  problem: string;
  reasoning: string;
  proposedSolution: string;
  evidenceStatements: string[];
  evidenceSignalIds: string[];
  estimatedSavings: { amount: number; currency: CurrencyCode };
  linkedSimulationId: string | null;
  steps: RecommendationStepRecord[];
  risks: RecommendationRiskRecord[];
  projectedMetrics: ProjectedMetricRecord[];
  /** Append-only. A rejection followed by an approval is two entries. */
  decisions: DecisionRecord[];
  createdAt: number;
}

export interface RecommendationFilters {
  search?: string;
  statuses?: RecommendationStatus[];
  impacts?: Level[];
  efforts?: Level[];
  processIds?: string[];
}

export interface DecisionInput {
  organizationId: string;
  recommendationId: string;
  action: DecisionAction;
  actorUserId: string | null;
  actorName: string;
  note: string | null;
  /** States the recommendation may legally be in for this action to apply. */
  allowedFrom: readonly RecommendationStatus[];
  /** Status to move to. Null for actions that comment without transitioning. */
  nextStatus: RecommendationStatus | null;
  at: number;
}

export type DecisionOutcome =
  | { applied: true; recommendation: RecommendationRecord }
  /** The transition was refused; `currentStatus` is what the row actually holds. */
  | { applied: false; currentStatus: RecommendationStatus };

export interface RecommendationRepository {
  list(
    organizationId: string,
    filters: RecommendationFilters,
    limit: number,
  ): Promise<RecommendationRecord[]>;

  find(organizationId: string, id: string): Promise<RecommendationRecord | null>;

  /**
   * Records a decision and moves the recommendation, atomically.
   *
   * The whole operation is one transaction and the status change is conditional
   * on the row still being in one of `allowedFrom`. That condition is what makes
   * two simultaneous approvals safe: the first moves the row, the second finds
   * nothing left to move and comes back `applied: false`. Reading the status and
   * then writing it would let both callers pass the check and file two
   * decisions for one approval.
   *
   * Implementations must not write the decision row unless the transition won.
   */
  recordDecision(input: DecisionInput): Promise<DecisionOutcome>;
}

export const SIMULATION_REPOSITORY = Symbol("SimulationRepository");

export type SimulationStatus = "draft" | "queued" | "running" | "complete" | "failed";

export type ScenarioLeverKind =
  | "traffic-multiplier"
  | "disable-dependency"
  | "capacity-change"
  | "sla-target"
  | "remove-step"
  | "async-queue"
  | "retry-policy";

export interface ScenarioLeverRecord {
  id: string;
  kind: ScenarioLeverKind;
  label: string;
  description: string;
  /** Numeric levers carry a value; structural levers are on/off and leave it null. */
  value: number | null;
  minValue: number | null;
  maxValue: number | null;
  step: number | null;
  unit: string | null;
  target: string | null;
  enabled: boolean;
}

export interface SimulationMetricRecord {
  key: string;
  label: string;
  unit: string;
  /** Observed. */
  baseline: number;
  /** Projected. */
  simulated: number;
  /** Mandatory band on `simulated`. A projection without one reads as a measurement. */
  uncertainty: number;
  polarity: "higher-is-better" | "lower-is-better" | "neutral";
}

export interface SimulationNodeOutcomeRecord {
  nodeKey: string;
  label: string;
  baselineLatencyMs: number;
  simulatedLatencyMs: number;
  /** 0..1, and allowed to exceed 1 — a node at 140% is the finding. */
  saturation: number;
  becomesBottleneck: boolean;
}

export interface SimulationRecord {
  id: string;
  organizationId: string;
  processConfigId: string | null;
  processName: string;
  name: string;
  description: string | null;
  status: SimulationStatus;
  createdByUserId: string | null;
  createdByName: string;
  completedAt: number | null;
  runtimeSeconds: number;
  levers: ScenarioLeverRecord[];
  metrics: SimulationMetricRecord[];
  nodeOutcomes: SimulationNodeOutcomeRecord[];
  baselineSeries: Array<{ t: number; value: number }>;
  simulatedSeries: Array<{ t: number; value: number }>;
  verdict: string | null;
  verdictLevel: "favourable" | "mixed" | "unfavourable" | null;
  confidence: number | null;
  /** Travels with the result so a verdict is never read without its caveats. */
  assumptions: string[];
  /** Why a run produced nothing. Set when `status` is "failed". */
  failureReason: string | null;
  linkedRecommendationId: string | null;
  createdAt: number;
}

export interface SimulationRepository {
  list(organizationId: string, limit: number): Promise<SimulationRecord[]>;
  find(organizationId: string, id: string): Promise<SimulationRecord | null>;
  /** Simulations are written whole and never edited; a re-run is a new row. */
  create(record: SimulationRecord): Promise<SimulationRecord>;

  /** Stored runs whose `createdAt` falls in `[fromMs, toMs)`. */
  countCreatedBetween(organizationId: string, fromMs: number, toMs: number): Promise<number>;
}

export const AI_CHANGE_REPOSITORY = Symbol("AiChangeRepository");

export interface AiChangeQuery {
  organizationId: string;
  processId?: string;
  repository?: string;
  actorType?: ActorType;
  from?: number;
  to?: number;
  limit?: number;
}

export interface AiChangeRepository {
  upsert(record: AiChangeRecord): Promise<AiChangeRecord>;
  findByPr(
    organizationId: string,
    source: string,
    repository: string,
    prNumber: number,
  ): Promise<AiChangeRecord | null>;
  findBySha(organizationId: string, sha: string): Promise<AiChangeRecord | null>;
  findById(organizationId: string, id: string): Promise<AiChangeRecord | null>;
  list(query: AiChangeQuery): Promise<AiChangeRecord[]>;
  delete(organizationId: string, id: string): Promise<void>;
}

export const INTEGRATION_REPOSITORY = Symbol("IntegrationRepository");

export type IntegrationCategory =
  | "development"
  | "communication"
  | "payments"
  | "databases"
  | "cloud"
  | "productivity";

export type IntegrationState = "connected" | "degraded" | "error" | "disconnected";

export type IntegrationAuthType =
  | "oauth"
  | "github_app"
  | "api_key"
  | "connection"
  | "webhook_handover";

export interface IntegrationRecord {
  id: string;
  organizationId: string;
  name: string;
  vendor: string;
  category: IntegrationCategory;
  state: IntegrationState;
  authType: IntegrationAuthType;
  description: string | null;
  externalId: string | null;
  /** The credential inbound deliveries authenticate with. Never returned to a client. */
  apiKeyId: string | null;
  /** Non-secret provider configuration only. Secrets live on the ApiKey row. */
  settings: Record<string, unknown>;
  connectedAt: number | null;
  lastEventAt: number | null;
  disconnectedAt: number | null;
  mappedProcessIds: string[];
  createdAt: number;
}

/**
 * An integration and the credential its deliveries will authenticate with.
 *
 * The two are one draft rather than two writes for the same reason an account
 * is: an integration with no credential can never receive anything, and a
 * credential with no integration is an orphan nothing revokes. The store
 * decides uniqueness — `(organizationId, vendor, externalId)` — because a
 * read-then-write races two operators connecting the same vendor at once.
 */
export interface IntegrationDraft {
  integration: Omit<IntegrationRecord, "mappedProcessIds">;
  /** Absent for outbound connection connectors, which hold no inbound webhook key. */
  apiKey?: NewApiKey;
}

/**
 * Outcome of connecting a source.
 *
 * A vendor already present is an expected answer, not an exception: the console
 * offers the catalogue from a list that may be seconds stale, so losing the race
 * is normal and the caller has to handle it rather than see a 500.
 */
export type IntegrationCreation =
  | { created: true; integration: IntegrationRecord }
  | { created: false; conflict: "vendor" };

export interface IntegrationRepository {
  /**
   * Writes the integration and its credential atomically. See `IntegrationDraft`.
   *
   * This is the only path that accepts a `webhookSecret`; every read path blanks
   * it, so the secret exists in a response exactly once — in the reply to this
   * call — and can never be recovered afterwards.
   */
  create(draft: IntegrationDraft): Promise<IntegrationCreation>;

  list(
    organizationId: string,
    filters?: { states?: IntegrationState[]; categories?: IntegrationCategory[] },
  ): Promise<IntegrationRecord[]>;

  find(organizationId: string, id: string): Promise<IntegrationRecord | null>;

  /**
   * Workspace/account lookup across tenants.
   *
   * Slack Events API posts to one app URL and identifies the workspace in the
   * body (`team_id`). Tenancy cannot come from the path. Callers must still
   * ingest only into the organization on the returned row.
   */
  findByVendorExternalId(vendor: string, externalId: string): Promise<IntegrationRecord | null>;

  /**
   * Moves an integration between lifecycle states.
   *
   * Returns null when the row does not exist in this organization, so a caller
   * cannot tell a foreign id from an absent one.
   */
  setState(
    organizationId: string,
    id: string,
    state: IntegrationState,
    at: number,
  ): Promise<IntegrationRecord | null>;

  /**
   * Edits the fields the lifecycle does not own.
   *
   * `settings` is replaced wholesale rather than merged: the console sends the
   * complete map, and merging would leave no way to remove a key. Returns null
   * when the row is not in this organization, so a caller cannot tell a foreign
   * id from an absent one.
   *
   * `externalId` is on this patch but not on the console's PATCH route: it names
   * the resource at the provider, and it is set by the authorization flow when a
   * webhook is registered — never typed in by hand, because changing it would
   * orphan the subscription it points at.
   */
  update(
    organizationId: string,
    id: string,
    patch: { name?: string; settings?: Record<string, unknown>; externalId?: string },
  ): Promise<IntegrationRecord | null>;

  /**
   * Removes an integration.
   *
   * The credential it referenced is revoked rather than deleted: audit rows name
   * it, and a deleted key would leave them pointing at nothing.
   */
  remove(organizationId: string, id: string, at: number): Promise<boolean>;

  /**
   * Records that a delivery arrived.
   *
   * Monotonic by contract: implementations must never move the timestamp
   * backwards, so two deliveries racing, or one arriving out of order, cannot
   * make an integration look staler than it is. Callers do not read the result —
   * this is a metrics write on the ingest path and must never fail a delivery
   * that has already been stored.
   */
  touchLastEvent(integrationId: string, at: number): Promise<void>;

  /**
   * Connected or degraded integrations across every tenant.
   *
   * For the poller and token-refresh job, which cannot be scoped to one request
   * organization. Each row still carries `organizationId`; callers must never
   * ingest into a different tenant than the one on the row.
   */
  listForOutboundWork(): Promise<IntegrationRecord[]>;
}

export const INTEGRATION_CREDENTIAL_REPOSITORY = Symbol("IntegrationCredentialRepository");

/** A provider token, decrypted. Never leaves the integrations service. */
export interface IntegrationCredentialRecord {
  integrationId: string;
  accessToken: string;
  refreshToken: string | null;
  expiresAt: number | null;
  scopes: string[];
}

export interface IntegrationCredentialDraft {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: number | null;
  scopes: string[];
}

/**
 * The one place a provider token is written and read.
 *
 * Deliberately not a method on `IntegrationRepository`: that class states that no
 * method on it ever returns credential material, and the guarantee is worth more
 * than the saved file. Everything here is encrypted going in and decrypted coming
 * out, so a caller never sees ciphertext and the database never sees plaintext.
 */
export interface IntegrationCredentialRepository {
  /** Writes, or replaces, the credential for an integration. */
  save(integrationId: string, draft: IntegrationCredentialDraft, at: number): Promise<void>;

  read(integrationId: string): Promise<IntegrationCredentialRecord | null>;

  /**
   * Replaces the signing secret on the ApiKey an integration delivers through,
   * returning that key's public prefix — the handle in the delivery URL.
   *
   * The current secret is kept as previous until `previousExpiresAt`, so a
   * provider that is still signing with the old one is not dropped mid-switch.
   * Rotation rather than a read-back is what lets the integration repository keep
   * its no-secret-reads guarantee: registering a webhook needs *a* secret both
   * sides know, and minting a new one is strictly safer than teaching some other
   * code path to decrypt the old one. Returning the prefix in the same call means
   * the caller has both halves of the registration — where to deliver, and what
   * to sign with — without a second query. Null when the integration is not in
   * this organization or has no credential attached.
   */
  rotateWebhookSecret(
    organizationId: string,
    integrationId: string,
    secret: string,
    previousExpiresAt: number,
  ): Promise<string | null>;

  /**
   * Credentials whose access token expires at or before `beforeMs` and that
   * still hold a refresh token. Decrypted. For the refresh job only.
   */
  listRefreshable(beforeMs: number): Promise<
    Array<
      IntegrationCredentialRecord & {
        organizationId: string;
        vendor: string;
      }
    >
  >;
}

export const INTEGRATION_RESOURCE_REPOSITORY = Symbol("IntegrationResourceRepository");
export const INTEGRATION_SYNC_REPOSITORY = Symbol("IntegrationSyncRepository");

export interface IntegrationResourceRecord {
  id: string;
  organizationId: string;
  integrationId: string;
  externalId: string;
  resourceType: string;
  name: string;
  selected: boolean;
  metadata: Record<string, unknown>;
  createdAt: number;
}

export interface IntegrationResourceRepository {
  list(organizationId: string, integrationId: string): Promise<IntegrationResourceRecord[]>;
  listSelected(organizationId: string, integrationId: string): Promise<IntegrationResourceRecord[]>;
  upsert(record: IntegrationResourceRecord): Promise<IntegrationResourceRecord>;
}

export type IntegrationSyncKind = "initial" | "incremental";
export type IntegrationSyncStatus = "pending" | "running" | "succeeded" | "failed";

export interface IntegrationSyncRecord {
  id: string;
  organizationId: string;
  integrationId: string;
  kind: IntegrationSyncKind;
  status: IntegrationSyncStatus;
  cursor: string | null;
  startedAt: number | null;
  completedAt: number | null;
  recordsProcessed: number;
  recordsFailed: number;
  error: string | null;
  createdAt: number;
}

export interface IntegrationSyncRepository {
  create(
    record: Omit<
      IntegrationSyncRecord,
      "status" | "startedAt" | "completedAt" | "recordsProcessed" | "recordsFailed" | "error"
    > & { status?: IntegrationSyncStatus },
  ): Promise<IntegrationSyncRecord>;

  list(organizationId: string, integrationId: string): Promise<IntegrationSyncRecord[]>;
  find(organizationId: string, id: string): Promise<IntegrationSyncRecord | null>;
  listPending(limit: number): Promise<IntegrationSyncRecord[]>;
  latestSucceeded(
    organizationId: string,
    integrationId: string,
    kind: IntegrationSyncKind,
  ): Promise<IntegrationSyncRecord | null>;
  markRunning(organizationId: string, id: string, at: number): Promise<IntegrationSyncRecord | null>;
  complete(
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
  ): Promise<IntegrationSyncRecord | null>;
}

export const SETTINGS_REPOSITORY = Symbol("SettingsRepository");

/**
 * What an organization has configured about itself.
 *
 * Every field here is stored. `enforced` lists the settings that currently
 * change the platform's behaviour. Retention is enforced by the worker sweep;
 * idle timeout and MFA at session time; IP allowlists at session establishment
 * and on API keys. Inbound provider webhooks skip the allowlist.
 */
export interface OrganizationSettingsRecord {
  organizationId: string;
  timezone: string;
  defaultCurrency: CurrencyCode;
  eventRetentionDays: number;
  signalRetentionDays: number;
  alertMinimumSeverity: string;
  requireMfa: boolean;
  /**
   * Minutes a session may sit unused before it must be re-established.
   *
   * Enforced at refresh: a refresh token presented after this long is refused
   * and the session revoked.
   */
  sessionIdleMinutes: number;
  /**
   * CIDR ranges that may establish console sessions or present API keys.
   *
   * Empty means unrestricted. A missing client address against a non-empty
   * list is a refusal. Provider webhooks never consult this.
   */
  allowedCidrs: string[];
  updatedAt: number;
}

/** The settings a caller may currently change, because they currently do something. */
export type WritableSetting =
  | "sessionIdleMinutes"
  | "requireMfa"
  | "eventRetentionDays"
  | "signalRetentionDays"
  | "allowedCidrs";

export interface SettingsRepository {
  /** Returns the row, creating it with defaults if the organization has none. */
  find(organizationId: string): Promise<OrganizationSettingsRecord>;

  update(
    organizationId: string,
    changes: Partial<Pick<OrganizationSettingsRecord, WritableSetting>>,
    at: number,
  ): Promise<OrganizationSettingsRecord>;
}

export const FEDERATED_ACCOUNT_REPOSITORY = Symbol("FederatedAccountRepository");

export type FederatedProvider = "google" | "github";

/**
 * An external identity linked to an account.
 *
 * `providerAccountId` is the join, never the email. An address can be changed
 * or reassigned at the provider, and treating it as the identity is how one
 * person ends up signed in as another.
 */
export interface FederatedAccountRecord {
  id: string;
  userId: string;
  provider: FederatedProvider;
  providerAccountId: string;
  email: string;
  /** Whether the provider asserted the address was verified, at link time. */
  emailVerified: boolean;
  createdAt: number;
  lastLoginAt: number | null;
}

export interface FederatedAccountRepository {
  findByProviderAccount(
    provider: FederatedProvider,
    providerAccountId: string,
  ): Promise<FederatedAccountRecord | null>;

  listForUser(userId: string): Promise<FederatedAccountRecord[]>;

  link(record: FederatedAccountRecord): Promise<FederatedAccountRecord>;

  touchLastLogin(id: string, at: number): Promise<void>;
}

export const PASSWORD_RESET_REPOSITORY = Symbol("PasswordResetRepository");

/**
 * A one-time link for setting a forgotten password.
 *
 * Only the digest is held. A leaked table must not hand over working links —
 * and a password reset link is the single most valuable thing to leak, because
 * it bypasses the password entirely.
 */
export interface PasswordResetRecord {
  id: string;
  userId: string;
  tokenHash: string;
  /** Captured at issue time: a reset requested before an address change must not work after it. */
  email: string;
  createdAt: number;
  expiresAt: number;
  consumedAt: number | null;
  requestedIp: string | null;
}

export interface PasswordResetRepository {
  create(record: PasswordResetRecord): Promise<void>;
  findByTokenHash(tokenHash: string): Promise<PasswordResetRecord | null>;

  /**
   * Redeems the token, sets the new password and revokes every session, in one
   * write.
   *
   * Together, because the three are one decision. A password changed without
   * the sessions being cut leaves whoever forced the reset still signed in,
   * which is the exact scenario a reset is usually a response to.
   */
  consume(input: {
    id: string;
    userId: string;
    passwordHash: string;
    at: number;
  }): Promise<void>;

  /** Invalidates outstanding links for a user, so only the newest one works. */
  invalidateOutstanding(userId: string, at: number): Promise<void>;
}

export const MFA_CHALLENGE_REPOSITORY = Symbol("MfaChallengeRepository");
export const MFA_BACKUP_CODE_REPOSITORY = Symbol("MfaBackupCodeRepository");

export type MfaChallengePurpose = "verify" | "enroll";

export interface MfaChallengeRecord {
  id: string;
  userId: string;
  organizationId: string;
  tokenHash: string;
  purpose: MfaChallengePurpose;
  createdAt: number;
  expiresAt: number;
  consumedAt: number | null;
  requestedIp: string | null;
}

export interface MfaChallengeRepository {
  create(record: MfaChallengeRecord): Promise<void>;
  findByTokenHash(tokenHash: string): Promise<MfaChallengeRecord | null>;
  consume(id: string, at: number): Promise<void>;
  invalidateOutstanding(userId: string, at: number): Promise<void>;
}

export interface MfaBackupCodeRepository {
  /** Replaces unused codes. Consumed rows stay so a replay is a spent code, not an unknown one. */
  replaceUnused(userId: string, codes: Array<{ id: string; codeHash: string; createdAt: number }>): Promise<void>;
  consume(userId: string, codeHash: string, at: number): Promise<boolean>;
  deleteAll(userId: string): Promise<void>;
}

export const ENCRYPTOR = Symbol("Encryptor");
export const EMAIL_SENDER = Symbol("EmailSender");
export const RATE_LIMITER = Symbol("RateLimiter");

/**
 * Symmetric encryption for values that must survive a database dump unread.
 *
 * Integration credentials are the reason this exists: an OAuth refresh token or
 * a database password sitting in plaintext turns a read-only leak of one table
 * into access to the customer's own systems.
 *
 * Authenticated encryption specifically — the ciphertext carries a tag, so a
 * row someone tampered with fails to decrypt instead of decrypting into
 * something else. `decrypt` therefore throws rather than returning null: a
 * credential that will not open is a fault to surface, not a value to fall back
 * from.
 */
export interface Encryptor {
  encrypt(plaintext: string): string;
  decrypt(ciphertext: string): string;
}

/**
 * What a person is told, and how.
 *
 * Production boots only with a real sender (`EMAIL_FROM` plus `SMTP_HOST` or
 * `EMAIL_WEBHOOK_URL`). Tests and local development keep `NoopEmailSender`,
 * which captures the last message so a token can be redeemed without ever
 * appearing in an HTTP body.
 */
export interface OutboundEmail {
  to: string;
  subject: string;
  /**
   * Plain text. Templating belongs to a provider, not to the domain; this is
   * the body, including a console URL when the message carries a one-time token.
   */
  body: string;
  /**
   * Optional HTML alternative. Nodemailer sends it as multipart/alternative;
   * the webhook mailer forwards it when present. Callers that only have text
   * omit it.
   */
  html?: string;
}

export interface EmailSendResult {
  /**
   * Whether the message actually left the building.
   *
   * False is not an error — it is the honest answer while no provider is
   * configured. Callers must not put the token on the HTTP response either way.
   */
  delivered: boolean;
  /** Why delivery did not happen, when it did not. */
  reason?: string;
}

export interface EmailSender {
  /**
   * Whether this sender is a real mailer.
   *
   * Password-reset uses this for the uniform `delivered` flag so a known and an
   * unknown address get the same JSON. It is not a claim that *this* address
   * received anything.
   */
  readonly configured: boolean;
  send(message: OutboundEmail): Promise<EmailSendResult>;
  /** Last captured message. Real providers return null; tests read the no-op. */
  lastSent(): OutboundEmail | null;
}

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

/**
 * Shared counter. In-process for tests; Redis in production so N replicas share
 * one budget rather than multiplying it.
 */
export interface RateLimiter {
  hit(key: string, limit: number, windowMs: number): Promise<RateLimitResult>;
}

/**
 * RAG document repository (Phase 2).
 *
 * Models the two-table pattern enforced by the migration: a `source` row that
 * carries the identity, hash and status of an uploaded document, and the
 * `chunk` rows that carry the embeddings and the text the chat assistant
 * cites back. Deletion is modelled as a single operation that must cascade,
 * because leaving chunks behind would quietly keep retired policies in
 * search results.
 *
 * The interface stays agnostic about *where* the vectors live: the Prisma
 * adapter stores them in pgvector, the memory adapter in a Map of
 * `Float32Array`s. Callers never see the storage choice, which is what makes
 * the memory driver viable for tests of the ingestion and search flows.
 */

export const RAG_DOCUMENT_REPOSITORY = Symbol("RagDocumentRepository");

export type RagDocumentStatus = "pending" | "processing" | "ready" | "failed";

export interface RagDocumentSource {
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
  status: RagDocumentStatus;
  statusDetail: string | null;
  tags: string[];
  createdAt: number;
  updatedAt: number;
  indexedAt: number | null;
}

export interface RagChunkDraft {
  id: string;
  documentId: string;
  organizationId: string;
  chunkIndex: number;
  content: string;
  tokenCount: number | null;
  embedding: readonly number[];
  embeddingModel: string;
  metadata: Record<string, unknown>;
}

export interface RagDocumentDraft {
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
}

export interface RagSearchQuery {
  organizationId: string;
  embedding: readonly number[];
  /** Raw user text used for the lexical half of the hybrid search. */
  text: string;
  /** Required for honest results — mixing vectors from different models yields nonsense distances. */
  embeddingModel: string;
  topK: number;
  /** Share of the final score attributed to the vector half; the rest goes to lexical. */
  vectorWeight: number;
}

export interface RagSearchHit {
  chunkId: string;
  documentId: string;
  title: string;
  chunkIndex: number;
  content: string;
  tags: string[];
  /** Cosine similarity in [0, 1], where 1 is identical. */
  vectorScore: number;
  /** Normalised lexical score in [0, 1]. */
  lexicalScore: number;
  /** Weighted combination used for ordering. */
  score: number;
  metadata: Record<string, unknown>;
}

export interface RagListQuery {
  organizationId: string;
  limit: number;
}

export interface RagIngestOutcome {
  document: RagDocumentSource;
  /** False when the same `contentHash` already existed; the caller may skip re-embedding in that case. */
  created: boolean;
}

export interface RagDocumentRepository {
  /**
   * Idempotent upsert of a document source.
   *
   * On conflict with `(organizationId, contentHash)` the existing row is
   * returned with `created=false`; the service then decides whether to
   * re-embed (model changed) or short-circuit.
   */
  upsertSource(draft: RagDocumentDraft): Promise<RagIngestOutcome>;

  markStatus(
    organizationId: string,
    documentId: string,
    status: RagDocumentStatus,
    statusDetail?: string,
  ): Promise<void>;

  /**
   * Replaces the chunk set for a document atomically.
   *
   * Called at the end of a successful indexing run so a partial failure
   * cannot leave half-indexed documents visible to retrieval. The
   * implementation is responsible for atomicity (a transaction in Prisma,
   * a swap in memory).
   */
  replaceChunks(
    organizationId: string,
    documentId: string,
    chunks: readonly RagChunkDraft[],
  ): Promise<void>;

  find(organizationId: string, id: string): Promise<RagDocumentSource | null>;

  list(query: RagListQuery): Promise<RagDocumentSource[]>;

  /** Returns true when a row was actually removed. False means absent (or belonged to another tenant). */
  delete(organizationId: string, id: string): Promise<boolean>;

  /**
   * Hybrid retrieval: vector similarity + full-text score, filtered by tenant.
   *
   * The caller provides the already-computed query embedding so the port
   * stays free of any dependency on the LLM runtime — this is purely a
   * database contract.
   */
  search(query: RagSearchQuery): Promise<RagSearchHit[]>;
}

/**
 * ML prediction cache (Phase 3).
 *
 * Snapshots of the Python ML service's answers, written when the refresh
 * endpoint runs and read by both the dashboard and the AI agent. The
 * payload is kept verbatim as JSON so a Phase-4 schema evolution on the
 * Python side does not force a Prisma migration here; the typed fields
 * (model name/version/framework, data fingerprint, summary) are what the
 * Node side filters and quotes.
 */

export const ML_PREDICTION_REPOSITORY = Symbol("MlPredictionRepository");

export type MlPredictionKind =
  | "sla-risk"
  | "anomaly-series"
  | "forecast"
  | "conformance";

export interface MlPredictionRecord {
  id: string;
  organizationId: string;
  /** Null for whole-organisation signals (anomaly series, forecast). */
  processId: string | null;
  kind: MlPredictionKind;
  /** When the ML service produced this answer, epoch ms. */
  computedAt: number;
  /** Verbatim ML response. The structure depends on `kind`. */
  payload: Record<string, unknown>;
  modelName: string;
  modelVersion: string;
  modelFramework: string;
  dataFingerprint: string;
  summary: string;
  createdAt: number;
}

export interface MlPredictionDraft {
  id: string;
  organizationId: string;
  processId: string | null;
  kind: MlPredictionKind;
  computedAt: number;
  payload: Record<string, unknown>;
  modelName: string;
  modelVersion: string;
  modelFramework: string;
  dataFingerprint: string;
  summary: string;
}

export interface MlPredictionQuery {
  organizationId: string;
  kinds?: readonly MlPredictionKind[];
  processId?: string | null;
  limit: number;
}

export interface MlPredictionRepository {
  insert(draft: MlPredictionDraft): Promise<MlPredictionRecord>;

  /**
   * The hot path for the AI tool: most recent prediction of a given kind.
   * Null when no snapshot exists yet.
   */
  latest(
    organizationId: string,
    kind: MlPredictionKind,
    processId?: string | null,
  ): Promise<MlPredictionRecord | null>;

  list(query: MlPredictionQuery): Promise<MlPredictionRecord[]>;
}

/**
 * One-shot OAuth `nonce` values.
 *
 * The encrypted `state` blob is replayable until its TTL unless the nonce
 * inside it is reserved at `begin` and deleted on the first `complete`.
 */
export const OAUTH_NONCE_STORE = Symbol("OAuthNonceStore");

export interface OAuthNonceStore {
  /** False if this nonce is already reserved. */
  reserve(nonce: string, ttlMs: number): Promise<boolean>;
  /** False if missing, expired, or already consumed. */
  consume(nonce: string): Promise<boolean>;
}

export const BILLING_STORE = Symbol("BillingStore");
export const BILLING_PROVIDER = Symbol("BillingProvider");

export type SubscriptionStatusPort =
  | "trialing"
  | "active"
  | "past_due"
  | "canceled"
  | "incomplete"
  | "incomplete_expired"
  | "unpaid";

export interface SubscriptionRecord {
  id: string;
  organizationId: string;
  plan: Plan;
  status: SubscriptionStatusPort;
  billingProvider: "none" | "stripe" | "contract";
  interval: "month" | "year";
  externalCustomerId: string | null;
  externalSubscriptionId: string | null;
  currentPeriodStart: number | null;
  currentPeriodEnd: number | null;
  cancelAtPeriodEnd: boolean;
  trialEndsAt: number | null;
  /**
   * Stripe `event.created` (unix seconds) of the last webhook that mutated this
   * row. Older events are ignored so an out-of-order delivery cannot rewind
   * status or plan. Null until the first Stripe event is applied.
   */
  lastStripeEventCreated: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface EntitlementOverrideRecord {
  id: string;
  organizationId: string;
  key: string;
  numberValue: number | null;
  boolValue: boolean | null;
}

export interface BillingStore {
  findSubscription(organizationId: string): Promise<SubscriptionRecord | null>;
  findSubscriptionByExternalId(externalSubscriptionId: string): Promise<SubscriptionRecord | null>;
  upsertSubscription(record: SubscriptionRecord): Promise<SubscriptionRecord>;
  listOverrides(organizationId: string): Promise<EntitlementOverrideRecord[]>;
  upsertOverride(record: EntitlementOverrideRecord): Promise<EntitlementOverrideRecord>;
  /**
   * Records a Stripe event id so a retried delivery is a no-op.
   * Returns false when the event id was already stored.
   * Callers must `releaseWebhookEvent` if processing then fails, otherwise
   * Stripe retries are swallowed.
   */
  claimWebhookEvent(id: string, type: string): Promise<boolean>;
  /** Drops a claimed event id so Stripe can retry after a failed handler. */
  releaseWebhookEvent(id: string): Promise<void>;
}

export interface CheckoutSessionInput {
  organizationId: string;
  organizationName: string;
  email: string;
  plan: "starter" | "growth" | "business";
  interval: "month" | "year";
  trialDays: number | null;
  successUrl: string;
  cancelUrl: string;
  customerId: string | null;
}

export interface BillingInvoice {
  id: string;
  amountPaidCents: number;
  currency: string;
  status: string;
  createdAt: number;
  hostedInvoiceUrl: string | null;
  periodStart: number | null;
  periodEnd: number | null;
}

export interface EnsureCustomerInput {
  organizationId: string;
  email: string;
  name: string;
  existingCustomerId: string | null;
}

/**
 * The stored Stripe customer id does not exist under the current secret key
 * (typically a test-mode `cus_…` after switching to live keys).
 *
 * Distinct from `dependency_unavailable`: Stripe answered; the customer is gone.
 */
export class BillingCustomerNotFoundError extends Error {
  readonly kind = "billing_customer_not_found" as const;

  constructor(readonly customerId: string | null = null) {
    super("Stripe customer not found in the current billing mode.");
    this.name = "BillingCustomerNotFoundError";
  }
}

export function isBillingCustomerNotFoundError(error: unknown): error is BillingCustomerNotFoundError {
  return error instanceof BillingCustomerNotFoundError;
}

export interface BillingProvider {
  readonly configured: boolean;
  /**
   * One Stripe Customer per organization. Reuses `existingCustomerId` when that
   * customer still exists in the current Stripe mode; otherwise searches by
   * organization metadata and creates a replacement.
   */
  ensureCustomer(input: EnsureCustomerInput): Promise<string>;
  createCheckoutSession(input: CheckoutSessionInput): Promise<{ url: string; sessionId: string }>;
  /** Replaces the price on an existing subscription. */
  updateSubscriptionPlan(
    externalSubscriptionId: string,
    plan: "starter" | "growth" | "business",
    interval: "month" | "year",
  ): Promise<void>;
  createPortalSession(input: {
    customerId: string;
    returnUrl: string;
  }): Promise<{ url: string }>;
  cancelSubscription(externalSubscriptionId: string, atPeriodEnd: boolean): Promise<void>;
  resumeSubscription(externalSubscriptionId: string): Promise<void>;
  listInvoices(customerId: string): Promise<BillingInvoice[]>;
  /**
   * Verifies the Stripe signature and returns the event payload.
   * Memory provider accepts a JSON body when the signature is `whsec_test`.
   */
  parseWebhook(rawBody: Buffer, signature: string | undefined): BillingWebhookEvent;
}

export interface BillingWebhookEvent {
  id: string;
  type: string;
  /** Stripe `event.created` in unix seconds, or null when the payload omitted it. */
  created: number | null;
  data: Record<string, unknown>;
}

