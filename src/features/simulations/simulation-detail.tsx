"use client";

import Link from "next/link";
import { Clock, Lightbulb, SlidersHorizontal, User } from "lucide-react";

import { DefinitionRow, PageHeader } from "@/components/common/page-header";
import { CardSkeleton, ErrorState } from "@/components/common/states";
import { PredictedImpact } from "@/features/simulations/predicted-impact";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/primitives";
import { useAppState } from "@/hooks/use-app-state";
import { useRecommendation, useSimulation } from "@/hooks/use-insight-queries";
import { formatDateTime, formatDuration, formatNumber, formatRelative } from "@/lib/format";

export function SimulationDetail({ simulationId }: { simulationId: string }) {
  const { now } = useAppState();
  const { data: simulation, isLoading, error, refetch } = useSimulation(simulationId);
  const { data: recommendation } = useRecommendation(simulation?.linkedRecommendationId ?? null);

  if (isLoading) return <SimulationDetailSkeleton />;
  if (error) return <ErrorState error={error} onRetry={() => refetch()} />;
  if (!simulation) return null;

  return (
    <div className="space-y-4">
      <PageHeader
        title={simulation.name}
        subtitle={simulation.description ?? undefined}
        meta={
          <>
            <Badge variant="outline" className="capitalize">
              {simulation.status}
            </Badge>
            <Link
              href={`/processes/${simulation.processId}`}
              className="text-2xs text-muted-foreground hover:text-primary hover:underline"
            >
              {simulation.processName}
            </Link>
            <span className="flex items-center gap-1 text-2xs text-faint-foreground">
              <Clock className="size-3" />
              {formatRelative(simulation.createdAt, now)} · ran in {simulation.runtimeSeconds}s
            </span>
            <span className="flex items-center gap-1 font-mono text-2xs text-faint-foreground">
              <User className="size-3" />
              {simulation.createdByName}
            </span>
          </>
        }
        actions={
          <Button variant="secondary" size="sm" asChild>
            <Link href={`/simulations?process=${simulation.processId}`}>
              <SlidersHorizontal />
              Run a variation
            </Link>
          </Button>
        }
      />

      <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_19rem]">
        <PredictedImpact
          metrics={simulation.metrics}
          nodeOutcomes={simulation.nodeOutcomes}
          verdict={simulation.verdict}
          verdictLevel={simulation.verdictLevel}
          confidence={simulation.confidence}
          assumptions={simulation.assumptions}
          simulation={simulation}
        />

        <aside className="space-y-3">
          <Card>
            <CardHeader>
              <CardTitle>Scenario configuration</CardTitle>
              <span data-numeric className="text-2xs text-faint-foreground">
                {simulation.levers.length}
              </span>
            </CardHeader>
            <ul className="divide-y divide-border">
              {simulation.levers.map((lever) => (
                <li key={lever.id} className="px-4 py-2.5">
                  <p className="text-xs font-medium">{lever.label}</p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-2 text-2xs text-muted-foreground">
                    {lever.value != null && (
                      <span data-numeric className="rounded bg-muted px-1 font-mono">
                        {lever.unit === "ms"
                          ? formatDuration(lever.value)
                          : lever.unit === "ratio"
                            ? `${lever.value.toFixed(1)}×`
                            : formatNumber(lever.value, { decimals: 0 })}
                      </span>
                    )}
                    {lever.target && (
                      <span className="rounded bg-muted px-1 font-mono">{lever.target}</span>
                    )}
                    <span>{lever.description}</span>
                  </p>
                </li>
              ))}
            </ul>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Run details</CardTitle>
            </CardHeader>
            <CardContent className="p-4">
              <dl className="divide-y divide-border">
                <DefinitionRow label="Started">
                  <span className="font-mono text-2xs">{formatDateTime(simulation.createdAt)}</span>
                </DefinitionRow>
                {simulation.completedAt && (
                  <DefinitionRow label="Completed">
                    <span className="font-mono text-2xs">{formatDateTime(simulation.completedAt)}</span>
                  </DefinitionRow>
                )}
                <DefinitionRow label="Runtime">{simulation.runtimeSeconds}s</DefinitionRow>
                <DefinitionRow label="Created by">
                  <span className="font-mono text-2xs">{simulation.createdByName}</span>
                </DefinitionRow>
              </dl>
            </CardContent>
          </Card>

          {recommendation && (
            <Card>
              <CardHeader>
                <div className="flex items-center gap-2">
                  <Lightbulb className="size-3.5 text-muted-foreground" />
                  <CardTitle>Linked recommendation</CardTitle>
                </div>
              </CardHeader>
              <CardContent className="space-y-2 p-4">
                <p className="text-xs font-medium leading-snug">{recommendation.title}</p>
                <p className="line-clamp-3 text-2xs leading-relaxed text-muted-foreground">
                  {recommendation.problem}
                </p>
                <Button variant="secondary" size="xs" className="w-full" asChild>
                  <Link href={`/recommendations/${recommendation.id}`}>Review recommendation</Link>
                </Button>
              </CardContent>
            </Card>
          )}
        </aside>
      </div>
    </div>
  );
}

function SimulationDetailSkeleton() {
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Skeleton className="h-6 w-80" />
        <Skeleton className="h-4 w-full max-w-xl" />
      </div>
      <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_19rem]">
        <div className="space-y-3">
          <CardSkeleton height={320} />
          <CardSkeleton height={180} />
        </div>
        <div className="space-y-3">
          <CardSkeleton height={200} />
          <CardSkeleton height={140} />
        </div>
      </div>
    </div>
  );
}
