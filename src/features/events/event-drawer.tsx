"use client";

import Link from "next/link";
import { ArrowRight, Waypoints } from "lucide-react";

import { ActorBadge } from "@/components/common/actor-badge";
import { CopyableCode, JsonViewer } from "@/components/common/json-viewer";
import { DefinitionRow } from "@/components/common/page-header";
import { GitHubRefBadge } from "@/features/events/github-ref-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/overlays";
import { Skeleton } from "@/components/ui/primitives";
import { useAppState } from "@/hooks/use-app-state";
import { useEvent, useRelatedEvents, useSignals } from "@/hooks/use-insight-queries";
import { formatDateTime, formatDuration, formatPreciseTime, formatRelative } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { EventStatus } from "@/types/event";

export const EVENT_STATUS_VARIANT: Record<EventStatus, "ok" | "warn" | "critical" | "info"> = {
  success: "ok",
  retry: "warn",
  degraded: "warn",
  timeout: "critical",
  failure: "critical",
  neutral: "info",
};

export function EventDrawer({
  eventId,
  onClose,
}: {
  eventId: string | null;
  onClose: () => void;
}) {
  const { now } = useAppState();
  const { data: event, isLoading } = useEvent(eventId);
  const { data: related } = useRelatedEvents(eventId);
  const { data: signals } = useSignals({});

  const linkedSignals = signals?.filter((signal) => event?.signalIds.includes(signal.id)) ?? [];

  return (
    <Sheet open={Boolean(eventId)} onOpenChange={(open) => !open && onClose()}>
      <SheetContent widthClassName="sm:max-w-2xl">
        <SheetHeader>
          {isLoading || !event ? (
            <div className="w-full space-y-2">
              <Skeleton className="h-3 w-28" />
              <Skeleton className="h-5 w-56" />
            </div>
          ) : (
            <div className="min-w-0">
              <p className="font-mono text-2xs text-faint-foreground">
                {formatPreciseTime(event.timestamp)} UTC · {formatRelative(event.timestamp, now)}
              </p>
              <SheetTitle className="mt-0.5 truncate font-mono">{event.type}</SheetTitle>
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                <Badge variant={EVENT_STATUS_VARIANT[event.status]} className="capitalize">
                  {event.status}
                </Badge>
                <Badge variant="outline">{event.source}</Badge>
                {event.ref && (
                  <GitHubRefBadge refName={event.ref} refType={event.refType} eventType={event.type} />
                )}
                <ActorBadge actorType={event.actorType} rules={event.ai?.detectionRules} />
                <Link
                  href={`/processes/${event.processId}`}
                  className="text-2xs text-muted-foreground hover:text-primary hover:underline"
                >
                  {event.processName}
                </Link>
              </div>
            </div>
          )}
        </SheetHeader>

        <SheetBody className="space-y-5 px-5 py-4">
          {event && (
            <>
              <section>
                <h3 className="eyebrow mb-2">Metadata</h3>
                <dl className="divide-y divide-border rounded-md border border-border px-3">
                  <DefinitionRow label="Event id">
                    <CopyableCode value={event.id} />
                  </DefinitionRow>
                  <DefinitionRow label="Correlation id">
                    <CopyableCode value={event.correlationId} />
                  </DefinitionRow>
                  <DefinitionRow label="Timestamp">
                    <span className="font-mono text-2xs">{formatDateTime(event.timestamp)} UTC</span>
                  </DefinitionRow>
                  <DefinitionRow label="Processing duration">
                    <span className={cn(event.durationMs > 5000 && "text-warn")}>
                      {formatDuration(event.durationMs)}
                    </span>
                  </DefinitionRow>
                  <DefinitionRow label="Severity">
                    <span className="capitalize">{event.severity}</span>
                  </DefinitionRow>
                  {(event.actorLogin || event.actor) && (
                    <DefinitionRow label="Actor">
                      <span className="font-mono text-2xs">{event.actorLogin ?? event.actor}</span>
                    </DefinitionRow>
                  )}
                  {event.ai?.detectionRules && event.ai.detectionRules.length > 0 && (
                    <DefinitionRow label="AI rules" align="stack">
                      <ul className="space-y-0.5 text-left text-2xs text-muted-foreground">
                        {event.ai.detectionRules.map((rule) => (
                          <li key={rule.id}>
                            {rule.id}: {rule.detail}
                          </li>
                        ))}
                      </ul>
                    </DefinitionRow>
                  )}
                  {event.ref && (
                    <DefinitionRow label={event.refType === "tag" ? "Tag" : "Branch"}>
                      <GitHubRefBadge refName={event.ref} refType={event.refType} eventType={event.type} />
                    </DefinitionRow>
                  )}
                  {event.baseRef && (
                    <DefinitionRow label="Base branch">
                      <span className="font-mono text-2xs">{event.baseRef}</span>
                    </DefinitionRow>
                  )}
                  {event.defaultBranch && (
                    <DefinitionRow label="Default branch">
                      <span className="font-mono text-2xs">{event.defaultBranch}</span>
                    </DefinitionRow>
                  )}
                  <DefinitionRow label="Message">{event.message}</DefinitionRow>
                </dl>
              </section>

              <section>
                <h3 className="eyebrow mb-2">Payload</h3>
                <JsonViewer data={event.payload} />
              </section>

              {event.dependencies.length > 0 && (
                <section>
                  <h3 className="eyebrow mb-2">System dependencies</h3>
                  <ul className="flex flex-wrap gap-1.5">
                    {event.dependencies.map((dependency) => (
                      <li key={dependency}>
                        <Badge variant="outline" className="gap-1">
                          <Waypoints className="size-2.5" />
                          {dependency}
                        </Badge>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {linkedSignals.length > 0 && (
                <section>
                  <h3 className="eyebrow mb-2">Related signals</h3>
                  <ul className="space-y-1">
                    {linkedSignals.map((signal) => (
                      <li key={signal.id}>
                        <Link
                          href={`/signals/${signal.id}`}
                          className="flex items-center gap-2 rounded-md border border-border px-2.5 py-2 transition-colors hover:border-border-strong hover:bg-accent/40"
                        >
                          <Badge
                            variant={signal.severity === "critical" || signal.severity === "high" ? "critical" : "warn"}
                            className="shrink-0 capitalize"
                          >
                            {signal.severity}
                          </Badge>
                          <span className="min-w-0 flex-1 truncate text-xs">{signal.title}</span>
                          <ArrowRight className="size-3 shrink-0 text-faint-foreground" />
                        </Link>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              <section>
                <h3 className="eyebrow mb-2">
                  Related events · same correlation id
                </h3>
                {related?.length ? (
                  <ol className="divide-y divide-border rounded-md border border-border">
                    {related.map((sibling) => (
                      <li key={sibling.id} className="flex items-center gap-3 px-3 py-2">
                        <time
                          dateTime={new Date(sibling.timestamp).toISOString()}
                          className="shrink-0 font-mono text-2xs text-faint-foreground"
                        >
                          {formatPreciseTime(sibling.timestamp)}
                        </time>
                        <span className="min-w-0 flex-1 truncate font-mono text-xs">{sibling.type}</span>
                        <Badge variant={EVENT_STATUS_VARIANT[sibling.status]} className="shrink-0 capitalize">
                          {sibling.status}
                        </Badge>
                        <span data-numeric className="w-14 shrink-0 text-right text-2xs text-muted-foreground">
                          {formatDuration(sibling.durationMs)}
                        </span>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="rounded-md border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">
                    This event is not correlated with any other. It was emitted on its own.
                  </p>
                )}
              </section>
            </>
          )}
        </SheetBody>

        {event && (
          <SheetFooter>
            <Button variant="outline" size="sm" asChild>
              <Link href={`/processes/${event.processId}`}>Open process</Link>
            </Button>
            <Button size="sm" asChild>
              <Link href={`/events?correlation=${event.correlationId}`}>Trace correlation</Link>
            </Button>
          </SheetFooter>
        )}
      </SheetContent>
    </Sheet>
  );
}
