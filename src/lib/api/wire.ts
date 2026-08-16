import type { EventSeverity, EventSource, EventStatus, OperationalEvent } from "@/types/event";

/**
 * Wire shapes, and the translation into the console's domain types.
 *
 * The two vocabularies agree almost everywhere — they were written against each
 * other — so this file is small on purpose. What it exists for is the handful of
 * places where the API is more precise than the console's types, and where
 * flattening that precision would lose something real:
 *
 *   - the API calls an event's conclusion `outcome`; the console calls it
 *     `status`. Same values, different word.
 *   - the API returns `processId: string | null`, because correlation may not
 *     have resolved one. Null survives here; it is not turned into `""`, which
 *     would render as a link to nowhere.
 */

export interface WireEvent {
  id: string;
  timestamp: number;
  receivedAt: number;
  type: string;
  source: string;
  processId: string | null;
  outcome: EventStatus;
  severity: EventSeverity;
  durationMs: number | null;
  correlationId: string | null;
  message: string;
  entityType: string | null;
  entityId: string | null;
  payload?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  relatedEventIds?: string[];
}

export function toOperationalEvent(wire: WireEvent): OperationalEvent {
  return {
    id: wire.id,
    timestamp: wire.timestamp,
    type: wire.type,
    // `EventSource` is a closed union in the console but an open string on the
    // wire — any system can post events. The cast is the honest place to record
    // that: the console renders whatever arrives rather than dropping an event
    // whose source it has not heard of.
    source: wire.source as EventSource,
    // Nulls travel. `durationMs: 0` would claim an instantaneous operation and
    // `correlationId: ""` would group every uncorrelated event into one trace.
    processId: wire.processId,
    processName: wire.processId ?? "Uncorrelated",
    status: wire.outcome,
    severity: wire.severity,
    durationMs: wire.durationMs,
    correlationId: wire.correlationId,
    message: wire.message,
    payload: wire.payload ?? {},
    relatedEventIds: wire.relatedEventIds ?? [],
    // Neither is served by the read API yet. Empty is the truthful value: the
    // console renders "no linked signals", which is what it knows.
    signalIds: [],
    dependencies: [],
    actor: undefined,
  };
}

/**
 * The API's metric shape, which differs from the console's in one way that
 * matters: `value` is nullable, because a window with nothing to measure has no
 * p95 latency and no error rate. Zero would be a different, false claim.
 */
export interface WireMetric {
  key: string;
  label: string;
  value: number | null;
  unit: string;
  polarity: "higher-is-better" | "lower-is-better" | "neutral";
  delta?: { absolute: number; percent: number; direction: "up" | "down" | "flat" };
  series?: Array<{ t: number; value: number }>;
  description?: string;
}
