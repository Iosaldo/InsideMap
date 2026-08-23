"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { Activity, FlaskConical, Share2 } from "lucide-react";

import { MetricChart } from "@/components/charts/metric-chart";
import { HealthScore } from "@/components/common/health-score";
import { ConfidenceIndicator, SlaMeter } from "@/components/common/indicators";
import { MetricStat } from "@/components/common/metric-card";
import { DefinitionRow, PageHeader, SectionHeader } from "@/components/common/page-header";
import {
  AllClearState,
  CardSkeleton,
  EmptyState,
  ErrorState,
  RowSkeleton,
} from "@/components/common/states";
import { StatusBadge, StatusDot } from "@/components/common/status-indicator";
import { ProcessGraphCanvas } from "@/features/processes/process-graph";
import { ProcessNodePanel } from "@/features/processes/process-node-panel";
import { RecommendationCard } from "@/features/recommendations/recommendation-card";
import { SignalRow } from "@/features/signals/signal-row";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton, Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/primitives";
import {
  useProcess,
  useProcessGraph,
  useRecommendations,
  useSignals,
} from "@/hooks/use-insight-queries";
import { formatDuration, formatNumber, formatPercent } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { ProcessNodeData } from "@/types/process";

const TABS = [
  { value: "overview", label: "Overview" },
  { value: "timeline", label: "Timeline" },
  { value: "dependencies", label: "Dependencies" },
  { value: "signals", label: "Signals" },
  { value: "recommendations", label: "Recommendations" },
  { value: "simulation", label: "Simulation" },
];

export function ProcessDetail({ processId }: { processId: string }) {
  const { data: process, isLoading, error, refetch } = useProcess(processId);

  if (isLoading) return <ProcessDetailSkeleton />;
  if (error) return <ErrorState error={error} onRetry={() => refetch()} />;
  if (!process) return null;

  const unknown = process.status === "unknown";

  return (
    <div className="space-y-4">
      <PageHeader
        title={process.name}
        subtitle={process.description}
        meta={
          <>
            <StatusBadge status={process.status} />
            <Badge variant="outline">{process.domain}</Badge>
            <span className="text-2xs text-faint-foreground">
              Owned by {process.owner} · {process.ownerTeam}
            </span>
          </>
        }
        actions={
          <>
            <Button variant="ghost" size="sm" asChild>
              <Link href={`/process-map?process=${process.id}`}>
                <Share2 />
                Map
              </Link>
            </Button>
            <Button variant="outline" size="sm" asChild>
              <Link href={`/events?process=${process.id}`}>
                <Activity />
                Event stream
              </Link>
            </Button>
            <Button size="sm" asChild>
              <Link href={`/simulations?process=${process.id}`}>
                <FlaskConical />
                Simulate a change
              </Link>
            </Button>
          </>
        }
      />

      <Card>
        <CardContent className="flex flex-wrap items-center gap-x-8 gap-y-4 p-4">
          <HealthScore score={process.healthScore} status={process.status} size="lg" showLabel />
          <div className="grid flex-1 grid-cols-2 gap-x-8 gap-y-4 sm:grid-cols-3 xl:grid-cols-5">
            <MetricStat
              label="Throughput"
              value={unknown ? "—" : `${formatNumber(process.throughputPerMin, { compact: true })}/min`}
              hint="Completed runs per minute averaged over the selected window."
            />
            <MetricStat
              label="Avg duration"
              value={unknown ? "—" : formatDuration(process.avgDurationMs)}
              hint="Mean wall-clock time from first to last step."
            />
            <MetricStat
              label="p95 duration"
              value={unknown ? "—" : formatDuration(process.p95DurationMs)}
              hint="95th percentile. The tail is what customers notice."
            />
            <MetricStat
              label="Error rate"
              value={unknown ? "—" : formatPercent(process.errorRatePct, { decimals: 2 })}
              hint="Runs terminating in a failure state, excluding successful retries."
            />
            <div>
              <p className="eyebrow">SLA compliance</p>
              <div className="mt-1">
                {unknown ? (
                  <span className="text-sm text-faint-foreground">—</span>
                ) : (
                  <SlaMeter value={process.slaCompliancePct} />
                )}
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      {unknown && (
        <EmptyState
          title="This process cannot currently be measured"
          description="Its collector has not reported recently, so every metric on this page is unavailable rather than zero. Absence of signal is not evidence of health."
          action={
            <Button size="sm" variant="secondary" asChild>
              <Link href="/integrations">Check collector status</Link>
            </Button>
          }
        />
      )}

      <Tabs defaultValue="overview" className="space-y-4">
        <TabsList className="overflow-x-auto">
          {TABS.map((tab) => (
            <TabsTrigger key={tab.value} value={tab.value}>
              {tab.label}
            </TabsTrigger>
          ))}
        </TabsList>

        <TabsContent value="overview">
          <OverviewTab process={process} />
        </TabsContent>
        <TabsContent value="timeline">
          <TimelineTab processId={process.id} />
        </TabsContent>
        <TabsContent value="dependencies">
          <DependenciesTab process={process} />
        </TabsContent>
        <TabsContent value="signals">
          <SignalsTab processId={process.id} />
        </TabsContent>
        <TabsContent value="recommendations">
          <RecommendationsTab processId={process.id} />
        </TabsContent>
        <TabsContent value="simulation">
          <SimulationTab processId={process.id} processName={process.name} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

/* -------------------------------------------------------------- overview -- */

function OverviewTab({ process }: { process: NonNullable<ReturnType<typeof useProcess>["data"]> }) {
  const charts = [
    {
      title: "Latency",
      description: "Average duration per completed run.",
      series: process.latencySeries,
      unit: "ms" as const,
      color: "var(--chart-1)",
      threshold: { value: process.slaTargetMs, label: "SLA target" },
    },
    {
      title: "Throughput",
      description: "Completed runs per minute.",
      series: process.throughputSeries,
      unit: "per-minute" as const,
      color: "var(--chart-2)",
    },
    {
      title: "Errors",
      description: "Share of runs ending in a failure state.",
      series: process.errorSeries,
      unit: "percent" as const,
      color: "var(--chart-6)",
      threshold: { value: 1, label: "Threshold" },
    },
    {
      title: "SLA compliance",
      description: "Runs completing inside the agreed window.",
      series: process.slaSeries,
      unit: "percent" as const,
      color: "var(--chart-3)",
      threshold: { value: 99, label: "Target" },
    },
  ];

  return (
    <div className="space-y-4">
      <div className="grid gap-3 xl:grid-cols-2">
        {charts.map((chart) => (
          <Card key={chart.title}>
            <CardHeader>
              <div>
                <CardTitle>{chart.title}</CardTitle>
                <p className="mt-0.5 text-2xs text-faint-foreground">{chart.description}</p>
              </div>
            </CardHeader>
            <CardContent className="p-3">
              <MetricChart
                series={[
                  { key: chart.title, label: chart.title, data: chart.series ?? [], color: chart.color },
                ]}
                unit={chart.unit}
                // Only drawn when the target it marks is actually declared.
                threshold={
                  chart.threshold && chart.threshold.value != null
                    ? { value: chart.threshold.value, label: chart.threshold.label }
                    : undefined
                }
                height={168}
              />
            </CardContent>
          </Card>
        ))}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Where the time goes</CardTitle>
          <span className="text-2xs text-faint-foreground">Share of average duration by step</span>
        </CardHeader>
        <CardContent className="space-y-2 p-4">
          {process.stages.map((stage) => (
            <div key={stage.label} className="flex items-center gap-3">
              <StatusDot status={stage.status} />
              <span className="w-36 shrink-0 truncate text-xs">{stage.label}</span>
              <div className="h-3 flex-1 overflow-hidden rounded-sm bg-muted">
                <div
                  className={cn(
                    "h-full rounded-sm transition-[width] duration-500",
                    stage.status === "critical"
                      ? "bg-critical"
                      : stage.status === "warning"
                        ? "bg-warn"
                        : "bg-chart-1",
                  )}
                  style={{ width: `${Math.max(1, stage.sharePct ?? 0)}%` }}
                />
              </div>
              <span data-numeric className="w-12 shrink-0 text-right text-xs text-muted-foreground">
                {stage.sharePct}%
              </span>
              <span data-numeric className="w-16 shrink-0 text-right text-xs font-medium">
                {(stage.avgMs ?? 0) > 0 ? formatDuration(stage.avgMs) : "—"}
              </span>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}

/* -------------------------------------------------------------- timeline -- */

function TimelineTab({ processId }: { processId: string }) {
  const { data: graph, isLoading } = useProcessGraph(processId);
  const { data: process } = useProcess(processId);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);

  const selectedNode = useMemo<ProcessNodeData | null>(() => {
    if (!graph || !selectedNodeId) return null;
    return graph.nodes.find((node) => node.id === selectedNodeId)?.data ?? null;
  }, [graph, selectedNodeId]);

  return (
    <>
      <Card className="h-[30rem] overflow-hidden bg-surface-sunken">
        {isLoading && <Skeleton className="size-full" />}
        {graph && (
          <ProcessGraphCanvas
            graph={graph}
            selectedNodeId={selectedNodeId}
            onSelectNode={setSelectedNodeId}
            showMiniMap={false}
          />
        )}
      </Card>
      <ProcessNodePanel
        node={selectedNode}
        process={process}
        open={Boolean(selectedNode)}
        onOpenChange={(open) => !open && setSelectedNodeId(null)}
      />
    </>
  );
}

/* ---------------------------------------------------------- dependencies -- */

function DependenciesTab({ process }: { process: NonNullable<ReturnType<typeof useProcess>["data"]> }) {
  if (process.dependencies.length === 0) {
    return (
      <EmptyState
        title="No dependencies mapped"
        description="InsideMap has not observed this process calling any external system. Dependencies are discovered from event correlation, not declared manually."
      />
    );
  }

  return (
    <div className="grid gap-3 lg:grid-cols-2">
      {process.dependencies.map((dependency) => (
        <Card key={dependency.id}>
          <CardHeader>
            <div className="flex min-w-0 items-center gap-2">
              <StatusDot status={dependency.status} />
              <CardTitle className="truncate">{dependency.name}</CardTitle>
            </div>
            <Badge variant="outline" className="capitalize">
              {dependency.kind.replace("-", " ")}
            </Badge>
          </CardHeader>
          <CardContent className="p-4">
            <dl className="divide-y divide-border">
              <DefinitionRow label="Status">
                <StatusBadge status={dependency.status} />
              </DefinitionRow>
              <DefinitionRow label="Latency contribution">
                <span className="flex items-center justify-end gap-2">
                  <span className="h-1 w-16 overflow-hidden rounded-full bg-muted">
                    <span
                      className="block h-full rounded-full bg-chart-1"
                      style={{ width: `${dependency.contributionPct}%` }}
                    />
                  </span>
                  {dependency.contributionPct}%
                </span>
              </DefinitionRow>
              <DefinitionRow label="Observed latency">
                {(dependency.latencyMs ?? 0) > 0 ? formatDuration(dependency.latencyMs) : "—"}
              </DefinitionRow>
            </dl>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

/* --------------------------------------------------------------- signals -- */

function SignalsTab({ processId }: { processId: string }) {
  const { data, isLoading, error, refetch } = useSignals({ processIds: [processId] });

  if (isLoading) return <RowSkeleton rows={5} className="rounded-lg border border-border" />;
  if (error) return <ErrorState error={error} onRetry={() => refetch()} />;
  if (!data?.length) {
    return (
      <AllClearState
        title="No signals for this process"
        description="Nothing has crossed a detection threshold. Signals appear here the moment a detector flags a deviation."
      />
    );
  }

  return (
    <Card className="divide-y divide-border overflow-hidden">
      {data.map((signal) => (
        <SignalRow key={signal.id} signal={signal} />
      ))}
    </Card>
  );
}

/* ------------------------------------------------------- recommendations -- */

function RecommendationsTab({ processId }: { processId: string }) {
  const { data, isLoading, error, refetch } = useRecommendations({ processIds: [processId] });

  if (isLoading) {
    return (
      <div className="grid gap-3 lg:grid-cols-2">
        <CardSkeleton height={140} />
        <CardSkeleton height={140} />
      </div>
    );
  }
  if (error) return <ErrorState error={error} onRetry={() => refetch()} />;
  if (!data?.length) {
    return (
      <EmptyState
        title="No recommendations yet"
        description="A recommendation is only generated once there is enough corroborating evidence to justify a specific change. Nothing has met that bar for this process."
      />
    );
  }

  return (
    <div className="grid gap-3 lg:grid-cols-2">
      {data.map((recommendation) => (
        <RecommendationCard key={recommendation.id} recommendation={recommendation} />
      ))}
    </div>
  );
}

/* ------------------------------------------------------------ simulation -- */

function SimulationTab({ processId, processName }: { processId: string; processName: string }) {
  return (
    <Card>
      <CardContent className="flex flex-col items-center gap-4 px-6 py-12 text-center">
        <div className="flex size-10 items-center justify-center rounded-lg border border-forecast-border bg-forecast-bg text-forecast">
          <FlaskConical className="size-4" />
        </div>
        <div className="max-w-md space-y-1.5">
          <p className="text-sm font-medium">Model a change to {processName}</p>
          <p className="text-xs leading-relaxed text-muted-foreground">
            Adjust traffic, capacity, dependencies or the process structure itself, and see the predicted
            effect on latency, throughput, error probability and SLA risk before anything is applied to
            production.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <ConfidenceIndicator confidence={0.82} variant="compact" />
          <span className="text-2xs text-faint-foreground">
            Typical model confidence for this process
          </span>
        </div>
        <Button size="sm" asChild>
          <Link href={`/simulations?process=${processId}`}>Open scenario simulator</Link>
        </Button>
      </CardContent>
    </Card>
  );
}

/* -------------------------------------------------------------- skeleton -- */

function ProcessDetailSkeleton() {
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Skeleton className="h-6 w-64" />
        <Skeleton className="h-3.5 w-96" />
        <Skeleton className="h-4 w-48" />
      </div>
      <CardSkeleton height={64} />
      <Skeleton className="h-8 w-full max-w-lg" />
      <div className="grid gap-3 xl:grid-cols-2">
        <CardSkeleton height={168} />
        <CardSkeleton height={168} />
        <CardSkeleton height={168} />
        <CardSkeleton height={168} />
      </div>
    </div>
  );
}
