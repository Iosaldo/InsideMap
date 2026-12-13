import type { ActorType, AiActorMetadata } from "./actor";

/**
 * The canonical internal event model.
 *
 * Every external system speaks its own dialect. Normalization adapters translate
 * into this shape once, at the edge, so that nothing downstream — correlation,
 * detection, scoring — ever needs to know that Stripe and GitHub disagree about
 * what a timestamp is.
 *
 * The model is deliberately infrastructure-free: no ORM types, no framework
 * decorators. It is the vocabulary of the system, not a table definition.
 */

export type { ActorType, AiActorMetadata } from "./actor";

/** How an operation concluded. Detectors reason over this, not over raw payloads. */
export type EventOutcome = "success" | "failure" | "retry" | "timeout" | "degraded" | "neutral";

export type EventSeverity = "info" | "notice" | "warning" | "error";

/**
 * Lifecycle of an event inside the pipeline. `duplicate` is a terminal state
 * rather than an error: re-delivery is normal behaviour for every webhook
 * provider worth integrating with.
 */
export type ProcessingStatus =
  | "pending"
  | "processing"
  | "processed"
  | "failed"
  | "duplicate";

/** Bumped when the canonical shape changes, so stored events stay interpretable. */
export const CANONICAL_SCHEMA_VERSION = 2;

/**
 * Outcomes that represent a failed unit of work.
 *
 * `retry` is excluded on purpose: a retry that later succeeds is not a failure,
 * and counting it as one double-counts transient blips into the error rate.
 * `degraded` is likewise excluded — it is slow, not broken.
 */
const FAILURE_OUTCOMES: ReadonlySet<EventOutcome> = new Set<EventOutcome>([
  "failure",
  "timeout",
]);

export function isFailureOutcome(outcome: EventOutcome): boolean {
  return FAILURE_OUTCOMES.has(outcome);
}

/**
 * Processing statuses that mean InsideMap itself failed to handle the event.
 *
 * Distinct from `isFailureOutcome`: a Stripe `invoice.payment_failed` is a
 * successful delivery of a business failure, and counting it in the integration
 * error rate made a healthy connector look Critical. Dead-lettered messages are
 * marked `failed` before they leave the stream, so this is also the dead-letter
 * count as observed on the event record.
 */
export function isProcessingFailure(status: ProcessingStatus): boolean {
  return status === "failed";
}

/**
 * An event after normalization but before it belongs to anyone.
 *
 * Tenancy is applied by the pipeline from the authenticated credential — an
 * adapter never gets to decide which organization an event lands in, because
 * adapter input is attacker-controlled.
 */
export interface NormalizedEvent {
  /** Stable identifier assigned by the source system; the basis of idempotency. */
  sourceEventId: string;
  source: string;
  eventType: string;
  /** Domain object the event is about, e.g. "payment_intent". */
  entityType: string | null;
  entityId: string | null;
  /** When the event happened at the source, epoch milliseconds. */
  timestamp: number;
  /** Groups events belonging to one logical unit of work across systems. */
  correlationId: string | null;
  outcome: EventOutcome;
  severity: EventSeverity;
  /** Duration of the operation the event describes, when the source reports one. */
  durationMs: number | null;
  message: string;
  payload: Record<string, unknown>;
  /** Adapter-level provenance: which rules fired, what was inferred. */
  metadata: Record<string, unknown>;
  /**
   * Who performed the action. Absent (or `unknown`) when the source did not
   * name an actor or the event predates classification. Never inferred as human.
   */
  actorType?: ActorType;
  actorLogin?: string | null;
  ai?: AiActorMetadata | null;
}

/** A normalized event that has been assigned an owner and an identity. */
export interface CanonicalEvent extends NormalizedEvent {
  id: string;
  organizationId: string;
  /** When the platform received it. Diverges from `timestamp` under replay or lag. */
  receivedAt: number;
  /** Derived at ingestion; null until correlation resolves a process. */
  processId: string | null;
  processingStatus: ProcessingStatus;
  schemaVersion: number;
  idempotencyKey: string;
}

/** Ingestion lag in milliseconds — the basis of the collector-freshness signal. */
export function ingestionLagMs(event: CanonicalEvent): number {
  return Math.max(0, event.receivedAt - event.timestamp);
}
