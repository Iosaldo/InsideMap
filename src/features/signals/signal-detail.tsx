"use client";

import Link from "next/link";
import { BellOff, Check, FlaskConical, Lightbulb, Waypoints } from "lucide-react";
import { toast } from "sonner";

import { ConfidenceIndicator, SeverityBadge } from "@/components/common/indicators";
import { DefinitionRow, PageHeader } from "@/components/common/page-header";
import { CardSkeleton, ErrorState } from "@/components/common/states";
import { StatusDot } from "@/components/common/status-indicator";
import { EvidenceList, HypothesisPanel } from "@/features/signals/signal-evidence";
import { formatSignalDuration } from "@/features/signals/signal-row";
import { RecommendationCard } from "@/features/recommendations/recommendation-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/primitives";
import { useLiveClock } from "@/hooks/use-live-clock";
import {
  useAcknowledgeSignal,
  useCurrentUser,
  useMuteSignal,
  useRecommendations,
  useSignal,
  useSignalEvents,
} from "@/hooks/use-insight-queries";
import { SEVERITY_TO_STATUS, SIGNAL_CATEGORY_LABEL } from "@/lib/constants";
import {
  formatCurrency,
  formatDateTime,
  formatDuration,
  formatPreciseTime,
  formatRelative,
} from "@/lib/format";

export function SignalDetail({ signalId }: { signalId: string }) {
  // Live data, so the wall clock rather than the mock dataset's fixed clock.
  const now = useLiveClock();
  const { data: signal, isLoading, error, refetch } = useSignal(signalId);
  const { data: user } = useCurrentUser();
  const { data: events } = useSignalEvents(signalId);
  const { data: recommendations } = useRecommendations();

  const acknowledge = useAcknowledgeSignal();
  const mute = useMuteSignal();

  if (isLoading) return <SignalDetailSkeleton />;
  if (error) return <ErrorState error={error} onRetry={() => refetch()} />;
  if (!signal) return null;

  const linked = recommendations?.filter((rec) => signal.recommendationIds.includes(rec.id)) ?? [];
  const unmeasurable = signal.potentialImpact.amount === 0;

  return (
    <div className="space-y-4">
      <PageHeader
        title={signal.title}
        subtitle={signal.summary}
        meta={
          <>
            <SeverityBadge severity={signal.severity} />
            <Badge variant="outline">{SIGNAL_CATEGORY_LABEL[signal.category]}</Badge>
            <Badge variant={signal.state === "active" ? "default" : "outline"} className="capitalize">
              {signal.state}
            </Badge>
            <Link
              href={`/processes/${signal.processId}`}
              className="flex items-center gap-1 text-2xs text-muted-foreground hover:text-primary hover:underline"
            >
              <StatusDot status={SEVERITY_TO_STATUS[signal.severity]} size="sm" />
              {signal.processName}
            </Link>
          </>
        }
        actions={
          <>
            <Button
              variant="ghost"
              size="sm"
              disabled={mute.isPending || signal.state === "muted"}
              onClick={() =>
                mute.mutate(signal.id, {
                  onSuccess: () =>
                    toast.success("Signal muted", {
                      description: "It will stop appearing in active views until the pattern changes.",
                    }),
                })
              }
            >
              <BellOff />
              Mute
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={acknowledge.isPending || signal.state === "acknowledged"}
              onClick={() =>
                acknowledge.mutate(
                  { id: signal.id, actor: user?.email ?? "unknown" },
                  {
                    onSuccess: () =>
                      toast.success("Acknowledged", {
                        description: "Your team can see that you have taken ownership of this signal.",
                      }),
                  },
                )
              }
            >
              <Check />
              {signal.state === "acknowledged" ? "Acknowledged" : "Acknowledge"}
            </Button>
            <Button size="sm" asChild>
              <Link href={`/simulations?process=${signal.processId}`}>
                <FlaskConical />
                Simulate a fix
              </Link>
            </Button>
          </>
        }
      />

      <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="space-y-3">
          <EvidenceList evidence={signal.evidence} />
          <HypothesisPanel
            hypotheses={signal.hypotheses}
            evidence={signal.evidence}
            confidence={signal.confidence}
          />

          {linked.length > 0 && (
            <section className="space-y-2">
              <div className="flex items-center gap-2">
                <Lightbulb className="size-3.5 text-muted-foreground" />
                <h2 className="text-[0.8125rem] font-semibold">Recommendations from this signal</h2>
              </div>
              <div className="grid gap-3 lg:grid-cols-2">
                {linked.map((recommendation) => (
                  <RecommendationCard key={recommendation.id} recommendation={recommendation} compact />
                ))}
              </div>
            </section>
          )}

          {events && events.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>Correlated events</CardTitle>
                <Button variant="ghost" size="xs" asChild>
                  <Link href={`/events?process=${signal.processId}`}>Open event stream</Link>
                </Button>
              </CardHeader>
              <ul className="divide-y divide-border">
                {events.slice(0, 8).map((event) => (
                  <li key={event.id}>
                    <Link
                      href={`/events?event=${event.id}`}
                      className="flex items-center gap-3 px-4 py-2 transition-colors hover:bg-accent/40"
                    >
                      <time
                        dateTime={new Date(event.timestamp).toISOString()}
                        className="shrink-0 font-mono text-2xs text-faint-foreground"
                      >
                        {formatPreciseTime(event.timestamp)}
                      </time>
                      <span className="min-w-0 flex-1 truncate font-mono text-xs">{event.type}</span>
                      <Badge
                        variant={
                          event.status === "failure" || event.status === "timeout"
                            ? "critical"
                            : event.status === "degraded" || event.status === "retry"
                              ? "warn"
                              : "outline"
                        }
                      >
                        {event.status}
                      </Badge>
                      <span data-numeric className="w-14 shrink-0 text-right text-2xs text-muted-foreground">
                        {/* Not every source reports a duration. A dash says so;
                            rendering "0ms" would state a measurement nobody made. */}
                        {event.durationMs === null ? "—" : formatDuration(event.durationMs)}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>

        <aside className="space-y-3">
          <Card>
            <CardHeader>
              <CardTitle>Detection</CardTitle>
            </CardHeader>
            <CardContent className="p-4">
              <dl className="divide-y divide-border">
                <DefinitionRow label="Confidence">
                  <ConfidenceIndicator confidence={signal.confidence} variant="compact" />
                </DefinitionRow>
                <DefinitionRow label="Detector">
                  <code className="font-mono text-2xs">{signal.detector}</code>
                </DefinitionRow>
                <DefinitionRow label="First detected">
                  <span suppressHydrationWarning>{formatRelative(signal.detectedAt, now)}</span>
                </DefinitionRow>
                <DefinitionRow label="Last seen">
                  <span suppressHydrationWarning>{formatRelative(signal.lastSeenAt, now)}</span>
                </DefinitionRow>
                <DefinitionRow label="Duration">
                  {formatSignalDuration(signal.durationMinutes)}
                </DefinitionRow>
                <DefinitionRow label="Recurrence">
                  {signal.recurrence}× in 30 days
                </DefinitionRow>
                {signal.acknowledgedBy && (
                  <DefinitionRow label="Acknowledged by">
                    <span className="font-mono text-2xs">{signal.acknowledgedBy}</span>
                  </DefinitionRow>
                )}
              </dl>
              <p className="mt-3 border-t border-border pt-2.5 text-2xs leading-relaxed text-faint-foreground">
                Detected {formatDateTime(signal.detectedAt)} UTC
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Potential impact</CardTitle>
              <Badge variant="forecast">Projected</Badge>
            </CardHeader>
            <CardContent className="p-4">
              <p
                data-numeric
                className={`text-xl font-semibold tracking-[-0.02em] ${unmeasurable ? "text-faint-foreground" : "text-critical"}`}
              >
                {unmeasurable ? "Not measurable" : formatCurrency(signal.potentialImpact)}
              </p>
              <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                {signal.impactStatement}
              </p>
            </CardContent>
          </Card>

          {signal.affectedDependencies.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>Affected dependencies</CardTitle>
              </CardHeader>
              <ul className="divide-y divide-border">
                {signal.affectedDependencies.map((dependency) => (
                  <li key={dependency} className="flex items-center gap-2 px-4 py-2 text-xs">
                    <Waypoints className="size-3 shrink-0 text-faint-foreground" />
                    <span className="truncate">{dependency}</span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </aside>
      </div>
    </div>
  );
}

function SignalDetailSkeleton() {
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Skeleton className="h-6 w-2/3 max-w-xl" />
        <Skeleton className="h-3.5 w-full max-w-2xl" />
        <Skeleton className="h-4 w-64" />
      </div>
      <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="space-y-3">
          <CardSkeleton height={220} />
          <CardSkeleton height={260} />
        </div>
        <div className="space-y-3">
          <CardSkeleton height={180} />
          <CardSkeleton height={100} />
        </div>
      </div>
    </div>
  );
}
