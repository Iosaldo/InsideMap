"use client";

import Link from "next/link";
import { ArrowUpRight } from "lucide-react";

import { VolumeChart } from "@/components/charts/metric-chart";
import { MetricStat } from "@/components/common/metric-card";
import { ErrorState } from "@/components/common/states";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/primitives";
import { useEventVolume } from "@/hooks/use-insight-queries";
import { formatNumber, formatPercent } from "@/lib/format";
import { sum } from "@/lib/utils";

/**
 * Ingest volume over 24 hours. Its real job on this page is to answer "is the
 * platform still receiving data?" — a flat line here invalidates every other
 * panel, so it sits above the process table rather than buried below it.
 */
export function EventVolumeStrip() {
  const { data, isLoading, error, refetch } = useEventVolume();

  if (error) return <ErrorState error={error} onRetry={() => refetch()} compact />;

  const total = data ? sum(data.map((bucket) => bucket.total)) : 0;
  const failures = data ? sum(data.map((bucket) => bucket.failures)) : 0;
  const degraded = data ? sum(data.map((bucket) => bucket.degraded)) : 0;
  const failureRate = total === 0 ? 0 : (failures / total) * 100;

  return (
    <Card className="flex flex-col gap-4 p-4 lg:flex-row lg:items-center">
      <div className="grid shrink-0 grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4 lg:w-80 lg:grid-cols-2">
        <MetricStat
          label="Events · 24h"
          value={isLoading ? "—" : formatNumber(total, { compact: true })}
          hint="Total operational events ingested from every connected source in the last 24 hours."
        />
        <MetricStat
          label="Failure rate"
          value={isLoading ? "—" : formatPercent(failureRate, { decimals: 2 })}
          hint="Share of ingested events reporting a failure or timeout state."
        />
        <MetricStat
          label="Degraded"
          value={isLoading ? "—" : formatNumber(degraded, { compact: true })}
          hint="Events completing in a degraded or retried state."
        />
        <MetricStat
          label="Failures"
          value={isLoading ? "—" : formatNumber(failures, { compact: true })}
          hint="Events terminating in failure or timeout."
        />
      </div>

      <div className="min-w-0 flex-1">
        <div className="mb-1.5 flex items-center justify-between">
          <span className="eyebrow">Ingest volume · last 24 hours</span>
          <div className="flex items-center gap-3">
            <Legend />
            <Button variant="ghost" size="xs" asChild>
              <Link href="/events">
                Event stream
                <ArrowUpRight />
              </Link>
            </Button>
          </div>
        </div>
        {isLoading ? <Skeleton className="h-15 w-full" /> : <VolumeChart data={data ?? []} height={60} />}
      </div>
    </Card>
  );
}

function Legend() {
  return (
    <ul className="hidden items-center gap-2.5 text-2xs text-faint-foreground sm:flex">
      <LegendItem className="bg-chart-8/50" label="Normal" />
      <LegendItem className="bg-warn" label="Degraded" />
      <LegendItem className="bg-critical" label="Failed" />
    </ul>
  );
}

function LegendItem({ className, label }: { className: string; label: string }) {
  return (
    <li className="flex items-center gap-1">
      <span aria-hidden className={`size-1.5 rounded-[2px] ${className}`} />
      {label}
    </li>
  );
}
