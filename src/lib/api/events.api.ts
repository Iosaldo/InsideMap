import { EVENTS, EVENT_BY_ID, EVENT_SOURCES, EVENT_TYPES } from "@/mocks/events";
import { PAGE_SIZE, REFERENCE_NOW } from "@/lib/constants";
import { matchesSearch } from "@/lib/utils";
import type { Paginated } from "@/types/common";
import type { EventBucket, EventFilters, EventSource, OperationalEvent } from "@/types/event";
import { envelope, httpWithMeta, http, notFound, request, resolve, toQuery } from "./client";
import { toOperationalEvent, type WireEvent } from "./wire";

export interface EventQuery extends EventFilters {
  page?: number;
  pageSize?: number;
  /** Opaque cursor from a previous page's `nextCursor`. */
  cursor?: string;
  /** Window start, epoch ms. Events before this are excluded. */
  from?: number;
  to?: number;
}

function applyFilters(events: OperationalEvent[], query: EventQuery) {
  return events.filter((event) => {
    if (query.from != null && event.timestamp < query.from) return false;
    if (query.to != null && event.timestamp > query.to) return false;
    if (query.sources?.length && !query.sources.includes(event.source)) return false;
    if (
      query.processIds?.length &&
      (event.processId === null || !query.processIds.includes(event.processId))
    ) {
      return false;
    }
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
  return resolve(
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
    async () => {
      const pageSize = query.pageSize ?? PAGE_SIZE;
      const { data, meta } = await httpWithMeta<WireEvent[]>(
        `/events${toQuery({
          from: query.from,
          to: query.to,
          search: query.search,
          sources: query.sources,
          processIds: query.processIds,
          types: query.types,
          outcomes: query.statuses,
          severities: query.severities,
          limit: pageSize,
          cursor: query.cursor,
        })}`,
      );

      /**
       * The API is cursor-paginated and returns no total, which is the correct
       * model for an append-heavy table. The console still types a page and a
       * total, so both are reported for what they are: `total` is the count of
       * what was actually returned, not an estimate of the table, and `page`
       * stays 1 because a cursor has no ordinal.
       *
       * `nextCursor` rides along on the page so the caller can ask for more.
       * Widening the console's pagination model to cursors is the open item in
       * the contract document; this keeps the surface working meanwhile without
       * inventing a row count.
       */
      const result: Paginated<OperationalEvent> = {
        items: data.map(toOperationalEvent),
        total: data.length,
        page: 1,
        pageSize,
        hasMore: meta.pagination?.hasMore ?? false,
        nextCursor: meta.pagination?.nextCursor ?? null,
      };

      return { data: result, partial: meta.partial, generatedAt: meta.generatedAt };
    },
    { latencyFactor: 1.6 },
  );
}

export function getEvent(id: string): Promise<OperationalEvent> {
  return resolve(
    () => {
      const event = EVENT_BY_ID.get(id);
      if (!event) notFound("event");
      return event;
    },
    async () => toOperationalEvent(await http<WireEvent>(`/events/${encodeURIComponent(id)}`)),
  );
}

export function listRelatedEvents(id: string): Promise<OperationalEvent[]> {
  return resolve(
    () => {
      const event = EVENT_BY_ID.get(id);
      if (!event) notFound("event");
      return EVENTS.filter(
        (candidate) => candidate.correlationId === event.correlationId && candidate.id !== event.id,
      ).sort((a, b) => a.timestamp - b.timestamp);
    },
    async () => {
      const wire = await http<WireEvent[]>(`/events/${encodeURIComponent(id)}/related`);
      // The endpoint returns the whole group, this call means "the others".
      return wire.filter((event) => event.id !== id).map(toOperationalEvent);
    },
  );
}

/**
 * Volume histogram for the timeline header. Computed server-side in a real
 * deployment; the important part is that the client never buckets raw events.
 */
export function getEventHistogram(query: EventQuery = {}): Promise<EventBucket[]> {
  const bucketCount = 48;

  return resolve(
    () => {
      const to = query.to ?? REFERENCE_NOW;
      const from = query.from ?? to - 6 * 3_600_000;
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
    },
    () =>
      http<EventBucket[]>(
        `/events/histogram${toQuery({
          from: query.from,
          to: query.to,
          buckets: bucketCount,
          processIds: query.processIds,
          sources: query.sources,
        })}`,
      ),
  );
}

export function listEventFacets() {
  return resolve(
    () => ({ types: EVENT_TYPES, sources: EVENT_SOURCES }),
    async () => {
      const facets = await http<{ sources: string[]; types: string[]; processIds: string[] }>(
        "/events/facets",
      );
      // `EventSource` is closed in the console and open on the wire; the filter
      // bar offers whatever this tenant has actually received.
      return { types: facets.types, sources: facets.sources as EventSource[] };
    },
  );
}
