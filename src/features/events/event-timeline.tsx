"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  Activity,
  AlertOctagon,
  ChevronLeft,
  ChevronRight,
  Database,
  GitBranch,
  Workflow,
} from "lucide-react";

import { VolumeChart } from "@/components/charts/metric-chart";
import { FacetFilter, FilterBar, SearchField } from "@/components/common/filter-bar";
import {
  EmptyState,
  ErrorState,
  PartialDataNotice,
  RowSkeleton,
} from "@/components/common/states";
import { ActorBadge } from "@/components/common/actor-badge";
import { EVENT_STATUS_VARIANT, EventDrawer } from "@/features/events/event-drawer";
import { GitHubRefBadge } from "@/features/events/github-ref-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useAppState } from "@/hooks/use-app-state";
import { useEventFacets, useEventHistogram, useEvents, useProcessOptions } from "@/hooks/use-insight-queries";
import { formatDate, formatDuration, formatPreciseTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { EventSource, EventStatus, OperationalEvent } from "@/types/event";

const PAGE_SIZE = 60;
const ROW_HEIGHT = 40;

const STATUS_OPTIONS: Array<{ value: EventStatus; label: string; tone: "ok" | "warn" | "critical" | "info" }> = [
  { value: "success", label: "Success", tone: "ok" },
  { value: "degraded", label: "Degraded", tone: "warn" },
  { value: "retry", label: "Retry", tone: "warn" },
  { value: "timeout", label: "Timeout", tone: "critical" },
  { value: "failure", label: "Failure", tone: "critical" },
  { value: "neutral", label: "Neutral", tone: "info" },
];

export function EventTimeline() {
  const searchParams = useSearchParams();
  const { window: timeWindow } = useAppState();

  const [search, setSearch] = useState("");
  const [statuses, setStatuses] = useState<EventStatus[]>([]);
  const [sources, setSources] = useState<EventSource[]>([]);
  const [types, setTypes] = useState<string[]>([]);
  const [refs, setRefs] = useState<string[]>([]);
  const [processIds, setProcessIds] = useState<string[]>(() => {
    const fromUrl = searchParams.get("process");
    return fromUrl ? [fromUrl] : [];
  });
  const [page, setPage] = useState(1);
  const [selectedEventId, setSelectedEventId] = useState<string | null>(
    () => searchParams.get("event"),
  );

  const correlationFilter = searchParams.get("correlation");
  const effectiveSearch = correlationFilter ?? search;

  const query = useMemo(
    () => ({
      search: effectiveSearch,
      statuses,
      sources,
      types,
      refs,
      processIds,
      from: timeWindow.from,
      to: timeWindow.to,
      page,
      pageSize: PAGE_SIZE,
    }),
    [effectiveSearch, statuses, sources, types, refs, processIds, timeWindow, page],
  );

  const { data: envelope, isLoading, isFetching, error, refetch } = useEvents(query);
  const { data: histogram } = useEventHistogram({ ...query, page: undefined, pageSize: undefined });
  const { data: facets } = useEventFacets();
  const { data: processOptions } = useProcessOptions();

  // Any filter change invalidates the current page number.
  useEffect(() => {
    setPage(1);
  }, [effectiveSearch, statuses, sources, types, refs, processIds]);

  const events = envelope?.data.items ?? [];
  const total = envelope?.data.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const hasFilters =
    search !== "" ||
    statuses.length > 0 ||
    sources.length > 0 ||
    types.length > 0 ||
    refs.length > 0 ||
    processIds.length > 0;

  const reset = () => {
    setSearch("");
    setStatuses([]);
    setSources([]);
    setTypes([]);
    setRefs([]);
    setProcessIds([]);
  };

  return (
    <div className="space-y-3">
      <Card className="p-3">
        <div className="mb-1.5 flex items-center justify-between">
          <span className="eyebrow">Event density · selected window</span>
          <span data-numeric className="text-2xs text-faint-foreground">
            {total.toLocaleString("en-GB")} events
          </span>
        </div>
        <VolumeChart data={histogram ?? []} height={52} />
      </Card>

      <FilterBar hasFilters={hasFilters} onReset={reset} resultCount={total}>
        <SearchField
          value={search}
          onChange={setSearch}
          placeholder="Search events, types, correlation ids…"
          className="w-full sm:w-72"
        />
        <FacetFilter
          label="Status"
          icon={AlertOctagon}
          options={STATUS_OPTIONS}
          selected={statuses}
          onChange={setStatuses}
        />
        <FacetFilter
          label="Source"
          icon={Database}
          options={(facets?.sources ?? []).map((source) => ({ value: source, label: source }))}
          selected={sources}
          onChange={setSources}
        />
        <FacetFilter
          label="Type"
          icon={Activity}
          options={(facets?.types ?? []).map((type) => ({ value: type, label: type }))}
          selected={types}
          onChange={setTypes}
        />
        {(facets?.refs?.length ?? 0) > 0 && (
          <FacetFilter
            label="Branch"
            icon={GitBranch}
            options={(facets?.refs ?? []).map((ref) => ({ value: ref, label: ref }))}
            selected={refs}
            onChange={setRefs}
          />
        )}
        <FacetFilter
          label="Process"
          icon={Workflow}
          options={(processOptions ?? []).map((option) => ({ value: option.id, label: option.name }))}
          selected={processIds}
          onChange={setProcessIds}
        />
      </FilterBar>

      {correlationFilter && (
        <div className="flex items-center gap-2 rounded-md border border-info-border bg-info-bg px-3 py-1.5 text-xs text-info">
          <span>Tracing correlation</span>
          <code className="font-mono">{correlationFilter}</code>
          <Button variant="ghost" size="xs" className="ml-auto text-info" asChild>
            <a href="/events">Clear trace</a>
          </Button>
        </div>
      )}

      {envelope?.partial && (
        <PartialDataNotice
          reason={envelope.partial.reason}
          missingSources={envelope.partial.missingSources}
          coverage={envelope.partial.coverage}
        />
      )}

      {error && <ErrorState error={error} onRetry={() => refetch()} />}

      {isLoading && (
        <Card>
          <RowSkeleton rows={10} />
        </Card>
      )}

      {!isLoading && !error && events.length === 0 && (
        <EmptyState
          title="No events in this window"
          description={
            hasFilters
              ? "No event matches the current filters inside the selected time range. Try widening the range in the top bar or clearing a filter."
              : "Nothing was ingested during this window. If that is unexpected, check collector health under Integrations."
          }
          action={
            hasFilters ? (
              <Button size="sm" variant="secondary" onClick={reset}>
                Clear filters
              </Button>
            ) : undefined
          }
        />
      )}

      {events.length > 0 && (
        <Card className={cn("overflow-hidden", isFetching && "opacity-70 transition-opacity")}>
          <VirtualEventList events={events} onSelect={setSelectedEventId} selectedId={selectedEventId} />

          <div className="flex items-center justify-between gap-3 border-t border-border px-3 py-2">
            <span data-numeric className="text-2xs text-faint-foreground">
              Page {page} of {totalPages} · showing {events.length} of {total.toLocaleString("en-GB")}
            </span>
            <div className="flex items-center gap-1.5">
              <Button
                variant="outline"
                size="sm"
                disabled={page <= 1}
                onClick={() => setPage((value) => Math.max(1, value - 1))}
              >
                <ChevronLeft />
                Previous
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={page >= totalPages}
                onClick={() => setPage((value) => value + 1)}
              >
                Next
                <ChevronRight />
              </Button>
            </div>
          </div>
        </Card>
      )}

      <EventDrawer eventId={selectedEventId} onClose={() => setSelectedEventId(null)} />
    </div>
  );
}

/**
 * Virtualised row list.
 *
 * Even at 60 rows a page this is cheap, and it means the same component can
 * absorb a page size of 500 without the timeline becoming unusable — the shape
 * a real event stream takes as soon as it is pointed at production.
 */
function VirtualEventList({
  events,
  onSelect,
  selectedId,
}: {
  events: OperationalEvent[];
  onSelect: (id: string) => void;
  selectedId: string | null;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);

  const virtualizer = useVirtualizer({
    count: events.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 12,
  });

  return (
    <>
      <div className="flex items-center gap-3 border-b border-border bg-surface-sunken px-3 py-1.5 text-2xs font-semibold uppercase tracking-wider text-faint-foreground">
        <span className="w-24 shrink-0">Time</span>
        <span className="w-44 shrink-0">Event type</span>
        <span className="hidden w-32 shrink-0 xl:block">Branch</span>
        <span className="hidden w-28 shrink-0 lg:block">Source</span>
        <span className="hidden min-w-0 flex-1 md:block">Process</span>
        <span className="hidden w-24 shrink-0 xl:block">Actor</span>
        <span className="w-20 shrink-0 text-right">Status</span>
        <span className="w-16 shrink-0 text-right">Duration</span>
        <span className="hidden w-40 shrink-0 xl:block">Correlation</span>
      </div>

      <div ref={scrollRef} className="max-h-[calc(100dvh-24rem)] min-h-64 overflow-y-auto">
        <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
          {virtualizer.getVirtualItems().map((virtualRow) => {
            const event = events[virtualRow.index];
            const previous = events[virtualRow.index - 1];
            const newDay =
              !previous || formatDate(previous.timestamp) !== formatDate(event.timestamp);

            return (
              <div
                key={event.id}
                data-index={virtualRow.index}
                ref={virtualizer.measureElement}
                style={{
                  position: "absolute",
                  top: 0,
                  left: 0,
                  width: "100%",
                  transform: `translateY(${virtualRow.start}px)`,
                }}
              >
                {newDay && (
                  <div className="flex items-center gap-2 bg-surface-sunken/70 px-3 py-1">
                    <span className="eyebrow">{formatDate(event.timestamp)}</span>
                    <span aria-hidden className="h-px flex-1 bg-border" />
                  </div>
                )}
                <EventRow
                  event={event}
                  selected={event.id === selectedId}
                  onSelect={() => onSelect(event.id)}
                />
              </div>
            );
          })}
        </div>
      </div>
    </>
  );
}

function EventRow({
  event,
  selected,
  onSelect,
}: {
  event: OperationalEvent;
  selected: boolean;
  onSelect: () => void;
}) {
  const failed = event.status === "failure" || event.status === "timeout";

  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={selected}
      className={cn(
        "flex w-full items-center gap-3 border-b border-border/60 px-3 py-2 text-left text-xs transition-colors",
        selected ? "bg-primary-muted/30" : "hover:bg-accent/40",
      )}
    >
      <time
        dateTime={new Date(event.timestamp).toISOString()}
        className="w-24 shrink-0 font-mono text-2xs text-faint-foreground"
      >
        {formatPreciseTime(event.timestamp)}
      </time>

      <span className={cn("w-44 shrink-0 truncate font-mono", failed && "text-critical")}>
        {event.type}
      </span>

      <span className="hidden w-32 shrink-0 xl:block">
        {event.ref ? (
          <GitHubRefBadge refName={event.ref} refType={event.refType} eventType={event.type} />
        ) : (
          <span className="text-faint-foreground">—</span>
        )}
      </span>

      <span className="hidden w-28 shrink-0 truncate text-muted-foreground lg:block">{event.source}</span>

      <span className="hidden min-w-0 flex-1 truncate text-muted-foreground md:block">
        {event.processName}
      </span>

      <span className="hidden w-24 shrink-0 xl:block">
        <ActorBadge actorType={event.actorType} rules={event.ai?.detectionRules} />
      </span>

      <span className="w-20 shrink-0 text-right">
        <Badge variant={EVENT_STATUS_VARIANT[event.status]} className="capitalize">
          {event.status}
        </Badge>
      </span>

      <span
        data-numeric
        className={cn(
          "w-16 shrink-0 text-right tabular-nums",
          event.durationMs > 5000 ? "text-warn" : "text-muted-foreground",
        )}
      >
        {formatDuration(event.durationMs)}
      </span>

      <span className="hidden w-40 shrink-0 truncate font-mono text-2xs text-faint-foreground xl:block">
        {event.correlationId}
      </span>
    </button>
  );
}
