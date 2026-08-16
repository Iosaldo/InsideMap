import { isFailureOutcome, type CanonicalEvent } from "../events/canonical-event";
import type {
  EventBucketModel,
  EventDetailModel,
  EventFacetsModel,
  EventListItemModel,
} from "./read-models";

/**
 * Timeline aggregates: the shapes behind the event stream, its histogram and its
 * filter facets.
 */

/** Ceiling on histogram resolution. Beyond this the chart is noise, not detail. */
export const MAX_BUCKETS = 240;

/**
 * Buckets events into a fixed-width histogram.
 *
 * Every bucket in the range is emitted, including empty ones. A chart that skips
 * silent intervals draws a continuous line across a gap where nothing was
 * reported, which reads as "steady" when the truth is "we heard nothing".
 */
export function bucketEvents(
  events: readonly CanonicalEvent[],
  from: number,
  to: number,
  bucketCount: number,
): EventBucketModel[] {
  const count = Math.max(1, Math.min(Math.trunc(bucketCount), MAX_BUCKETS));
  const span = Math.max(to - from, 1);
  const width = span / count;

  const buckets: EventBucketModel[] = Array.from({ length: count }, (_unused, index) => ({
    t: Math.round(from + index * width),
    total: 0,
    failures: 0,
    degraded: 0,
  }));

  for (const event of events) {
    if (event.timestamp < from || event.timestamp > to) continue;

    // The final millisecond belongs to the last bucket rather than to one past it.
    const index = Math.min(count - 1, Math.floor((event.timestamp - from) / width));
    const bucket = buckets[index];
    if (!bucket) continue;

    bucket.total += 1;
    if (isFailureOutcome(event.outcome)) bucket.failures += 1;
    if (event.outcome === "degraded") bucket.degraded += 1;
  }

  return buckets;
}

/**
 * Distinct values available to filter on.
 *
 * Derived from the events actually present rather than from the enum, so the
 * filter bar offers what a tenant can find and not what the schema permits.
 */
export function buildFacets(events: readonly CanonicalEvent[]): EventFacetsModel {
  const sources = new Set<string>();
  const types = new Set<string>();
  const processIds = new Set<string>();

  for (const event of events) {
    sources.add(event.source);
    types.add(event.eventType);
    if (event.processId !== null) processIds.add(event.processId);
  }

  return {
    sources: [...sources].sort(),
    types: [...types].sort(),
    processIds: [...processIds].sort(),
  };
}

export function toEventListItem(event: CanonicalEvent): EventListItemModel {
  return {
    id: event.id,
    timestamp: event.timestamp,
    receivedAt: event.receivedAt,
    type: event.eventType,
    source: event.source,
    processId: event.processId,
    outcome: event.outcome,
    severity: event.severity,
    durationMs: event.durationMs,
    correlationId: event.correlationId,
    message: event.message,
    entityType: event.entityType,
    entityId: event.entityId,
  };
}

export function toEventDetail(
  event: CanonicalEvent,
  relatedEventIds: readonly string[],
): EventDetailModel {
  return {
    ...toEventListItem(event),
    payload: event.payload,
    metadata: event.metadata,
    processingStatus: event.processingStatus,
    relatedEventIds: [...relatedEventIds],
  };
}
