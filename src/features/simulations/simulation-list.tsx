"use client";

import Link from "next/link";
import { CircleAlert, CircleCheck, CircleDot, Clock } from "lucide-react";

import { ConfidenceIndicator } from "@/components/common/indicators";
import { EmptyState, ErrorState, RowSkeleton } from "@/components/common/states";
import { SectionHeader } from "@/components/common/page-header";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { useAppState } from "@/hooks/use-app-state";
import { useSimulations } from "@/hooks/use-insight-queries";
import { formatMetric, formatRelative } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { Simulation } from "@/types/simulation";

const VERDICT = {
  favourable: { icon: CircleCheck, className: "text-ok", label: "Favourable" },
  mixed: { icon: CircleDot, className: "text-warn", label: "Mixed" },
  unfavourable: { icon: CircleAlert, className: "text-critical", label: "Unfavourable" },
} as const;

export function SimulationList() {
  const { data, isLoading, error, refetch } = useSimulations();

  return (
    <section className="space-y-3">
      <SectionHeader
        title="Previous runs"
        description="Every simulation is kept with its levers, its result and the assumptions it was run under."
      />

      {isLoading && (
        <Card>
          <RowSkeleton rows={4} />
        </Card>
      )}

      {error && <ErrorState error={error} onRetry={() => refetch()} compact />}

      {data?.length === 0 && (
        <EmptyState
          compact
          title="No simulations yet"
          description="Configure a scenario above and run it. Results are saved so you can compare them later."
        />
      )}

      {data && data.length > 0 && (
        <Card className="divide-y divide-border overflow-hidden">
          {data.map((simulation) => (
            <SimulationRow key={simulation.id} simulation={simulation} />
          ))}
        </Card>
      )}
    </section>
  );
}

function SimulationRow({ simulation }: { simulation: Simulation }) {
  const { now } = useAppState();
  const verdict = VERDICT[simulation.verdictLevel ?? "mixed"] ?? VERDICT.mixed;
  const VerdictIcon = verdict.icon;
  const headline = simulation.metrics[0];

  return (
    <Link
      href={`/simulations/${simulation.id}`}
      className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 transition-colors hover:bg-accent/40"
    >
      <VerdictIcon className={cn("size-4 shrink-0", verdict.className)} />

      <div className="min-w-0 flex-1">
        <p className="truncate text-[0.8125rem] font-medium">{simulation.name}</p>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-2xs text-muted-foreground">
          <span>{simulation.processName}</span>
          <span aria-hidden className="text-border-strong">·</span>
          <span>
            {simulation.levers.length} lever{simulation.levers.length === 1 ? "" : "s"}
          </span>
          <span aria-hidden className="text-border-strong">·</span>
          <span className="font-mono">{simulation.createdByName}</span>
        </p>
      </div>

      {headline && (
        <div className="hidden shrink-0 text-right md:block">
          <p className="eyebrow">{headline.label}</p>
          <p data-numeric className="text-xs">
            <span className="text-muted-foreground">{formatMetric(headline.baseline, headline.unit)}</span>
            <span aria-hidden className="mx-1 text-faint-foreground">→</span>
            <span className="font-medium text-forecast">
              {formatMetric(headline.simulated, headline.unit)}
            </span>
          </p>
        </div>
      )}

      <div className="hidden shrink-0 lg:block">
        {simulation.confidence !== null && (
            <ConfidenceIndicator confidence={simulation.confidence} variant="compact" />
          )}
      </div>

      <Badge variant="outline" className={cn("shrink-0", verdict.className)}>
        {verdict.label}
      </Badge>

      <span className="flex shrink-0 items-center gap-1 text-2xs text-faint-foreground">
        <Clock className="size-3" />
        {formatRelative(simulation.createdAt, now)}
      </span>
    </Link>
  );
}
