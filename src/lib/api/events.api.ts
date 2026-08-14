import { EVENTS, EVENT_BY_ID, EVENT_SOURCES, EVENT_TYPES } from "@/mocks/events";
import { PAGE_SIZE, REFERENCE_NOW } from "@/lib/constants";
import { matchesSearch } from "@/lib/utils";
import type { Paginated } from "@/types/common";
import type { EventBucket, EventFilters, OperationalEvent } from "@/types/event";
import { envelope, notFound, request } from "./client";

export interface EventQuery extends EventFilters {
  page?: number;
  pageSize?: number;
  /** Window start, epoch ms. Events before this are excluded. */
  from?: number;
  to?: number;
}

function applyFilters(events: OperationalEvent[], query: EventQuery) {
  return events.filter((event) => {
    if (query.from != null && event.timestamp < query.from) return false;
    if (query.to != null && event.timestamp > query.to) return false;
    if (query.sources?.length && !query.sources.includes(event.source)) return false;
    if (query.processIds?.length && !query.processIds.includes(event.processId)) return false;
    if (query.types?.length && !query.types.includes(event.type)) return false;
    if (query.statuses?.length && !query.statuses.includes(event.status)) return false;
    if (query.severities?.length && !query.severities.includes(event.severity)) return false;
    return matchesSearch(
      query.search,
      event.type,
      event.message,
      event.correlationId,
      event.processName,
      event.source,
      event.id,
    );
  });
}

/**
 * Paginated by design. The events surface is the one place where an unbounded
 * fetch would be genuinely damaging, so the API never offers one.
 */
export function listEvents(query: EventQuery = {}) {
  return request(
    () => {
      const page = query.page ?? 1;
      const pageSize = query.pageSize ?? PAGE_SIZE;
      const filtered = applyFilters(EVENTS, query);
      const start = (page - 1) * pageSize;
      const items = filtered.slice(start, start + pageSize);

      const result: Paginated<OperationalEvent> = {
        items,
        total: filtered.length,
        page,
        pageSize,
        hasMore: start + pageSize < filtered.length,
      };

      // One collector is known to be down, so event coverage is genuinely partial.
      return envelope(result, {
        reason: "One collector has not reported in the selected window.",
        missingSources: ["idv-eu-west"],
        coverage: 0.97,
      });
    },
    { latencyFactor: 1.6 },
  );
}

export function getEvent(id: string): Promise<OperationalEvent> {
  return request(() => {
    const event = EVENT_BY_ID.get(id);
    if (!event) notFound("event");
    return event;
  });
}

export function listRelatedEvents(id: string): Promise<OperationalEvent[]> {
  return request(() => {
    const event = EVENT_BY_ID.get(id);
    if (!event) notFound("event");
    return EVENTS.filter(
      (candidate) => candidate.correlationId === event.correlationId && candidate.id !== event.id,
    ).sort((a, b) => a.timestamp - b.timestamp);
  });
}

/**
 * Volume histogram for the timeline header. Computed server-side in a real
 * deployment; the important part is that the client never buckets raw events.
 */
export function getEventHistogram(query: EventQuery = {}): Promise<EventBucket[]> {
  return request(() => {
    const to = query.to ?? REFERENCE_NOW;
    const from = query.from ?? to - 6 * 3_600_000;
    const bucketCount = 48;
    const width = Math.max(1, Math.round((to - from) / bucketCount));
    const filtered = applyFilters(EVENTS, query);

    const buckets: EventBucket[] = Array.from({ length: bucketCount }, (_, i) => ({
      t: from + i * width,
      total: 0,
      failures: 0,
      degraded: 0,
    }));

    for (const event of filtered) {
      const index = Math.floor((event.timestamp - from) / width);
      if (index < 0 || index >= bucketCount) continue;
      buckets[index].total += 1;
      if (event.status === "failure" || event.status === "timeout") buckets[index].failures += 1;
      if (event.status === "degraded" || event.status === "retry") buckets[index].degraded += 1;
    }

    return buckets;
  });
}

export function listEventFacets() {
  return request(() => ({
    types: EVENT_TYPES,
    sources: EVENT_SOURCES,
  }));
}
