import type { Paginated } from "@/types/common";
import type { EventBucket, EventFilters, OperationalEvent } from "@/types/event";
import type { DataEnvelope } from "@/types/common";
import { http, queryString } from "./client";

export interface EventQuery extends EventFilters {
  page?: number;
  pageSize?: number;
  /** Window start, epoch ms. Events before this are excluded. */
  from?: number;
  to?: number;
}

/**
 * Paginated by design. The events surface is the one place where an unbounded
 * fetch would be genuinely damaging, so the API never offers one.
 */
export function listEvents(
  query: EventQuery = {},
): Promise<DataEnvelope<Paginated<OperationalEvent>>> {
  const pageSize = query.pageSize ?? 50;
  const search = queryString({
    from: query.from,
    to: query.to,
    sources: query.sources,
    processId: query.processIds?.[0],
    ref: query.refs,
    limit: pageSize,
  });

  return http<CanonicalEvent[]>(`/events${search}`).then((items) => ({
    data: {
      items: items.map(toOperationalEvent),
      total: items.length,
      page: query.page ?? 1,
      pageSize,
      hasMore: items.length === pageSize,
    },
    generatedAt: Date.now(),
  } satisfies DataEnvelope<Paginated<OperationalEvent>>));
}

export function getEvent(id: string): Promise<OperationalEvent> {
  return http<CanonicalEvent>(`/events/${encodeURIComponent(id)}`).then(toOperationalEvent);
}

export function listRelatedEvents(id: string): Promise<OperationalEvent[]> {
  return getEvent(id).then((event) =>
    listEvents({ pageSize: 50 }).then((page) =>
      page.data.items.filter(
        (candidate) => candidate.correlationId === event.correlationId && candidate.id !== event.id,
      ),
    ),
  );
}

/**
 * Volume histogram for the timeline header. Computed server-side in a real
 * deployment; the important part is that the client never buckets raw events.
 */
export function getEventHistogram(query: EventQuery = {}): Promise<EventBucket[]> {
  return listEvents({ ...query, pageSize: 200 }).then(({ data: { items } }) => {
    const to = query.to ?? Date.now();
    const from = query.from ?? to - 6 * 3_600_000;
    const width = Math.max(1, Math.round((to - from) / 48));
    const buckets = Array.from({ length: 48 }, (_, index) => ({
      t: from + index * width, total: 0, failures: 0, degraded: 0,
    }));
    for (const event of items) {
      const index = Math.floor((event.timestamp - from) / width);
      if (index < 0 || index >= buckets.length) continue;
      buckets[index].total += 1;
      if (event.status === "failure" || event.status === "timeout") buckets[index].failures += 1;
      if (event.status === "degraded" || event.status === "retry") buckets[index].degraded += 1;
    }
    return buckets;
  });
}

export function listEventFacets() {
  return listEvents({ pageSize: 200 }).then(({ data: { items } }) => ({
    types: [...new Set(items.map((event) => event.type))],
    sources: [...new Set(items.map((event) => event.source))],
    refs: [...new Set(items.flatMap((event) => (event.ref ? [event.ref] : [])))].sort(),
  }));
}

interface CanonicalEvent {
  id: string;
  timestamp: number;
  eventType: string;
  source: string;
  processId: string | null;
  outcome: OperationalEvent["status"];
  severity: OperationalEvent["severity"];
  durationMs: number | null;
  correlationId: string | null;
  message: string;
  payload: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  actorType?: OperationalEvent["actorType"];
  actorLogin?: string | null;
  ai?: OperationalEvent["ai"];
}

export function refFromMetadata(
  metadata: Record<string, unknown> | undefined,
): Pick<OperationalEvent, "ref" | "refType" | "baseRef" | "defaultBranch"> {
  if (!metadata) return {};
  const ref = typeof metadata.ref === "string" ? metadata.ref : undefined;
  const refType = metadata.refType === "tag" || metadata.refType === "branch" ? metadata.refType : undefined;
  const baseRef = typeof metadata.baseRef === "string" ? metadata.baseRef : undefined;
  const defaultBranch = typeof metadata.defaultBranch === "string" ? metadata.defaultBranch : undefined;
  return { ref, refType, baseRef, defaultBranch };
}

export function gitHubRefEvent(eventType: string): "create" | "delete" | null {
  if (eventType === "create" || eventType.startsWith("create.")) return "create";
  if (eventType === "delete" || eventType.startsWith("delete.")) return "delete";
  return null;
}

function toOperationalEvent(event: CanonicalEvent): OperationalEvent {
  return {
    id: event.id,
    timestamp: event.timestamp,
    type: event.eventType,
    source: event.source as OperationalEvent["source"],
    processId: event.processId ?? "",
    processName: event.processId ?? "Unknown process",
    status: event.outcome,
    severity: event.severity,
    durationMs: event.durationMs ?? 0,
    correlationId: event.correlationId ?? "",
    actor: event.actorLogin ?? undefined,
    actorType: event.actorType ?? "unknown",
    actorLogin: event.actorLogin ?? null,
    ai: event.ai ?? null,
    message: event.message,
    payload: event.payload,
    ...refFromMetadata(event.metadata),
    relatedEventIds: [],
    signalIds: [],
    dependencies: [],
  };
}
