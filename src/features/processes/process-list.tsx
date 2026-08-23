"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { Activity, Gauge, Layers, Radar } from "lucide-react";

import { Sparkline } from "@/components/charts/sparkline";
import { FacetFilter, FilterBar, SearchField } from "@/components/common/filter-bar";
import { HealthScore } from "@/components/common/health-score";
import { SlaMeter } from "@/components/common/indicators";
import { EmptyState, ErrorState, TableSkeleton } from "@/components/common/states";
import { StatusBadge, StatusDot } from "@/components/common/status-indicator";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/primitives";
import { useProcessDomains, useProcesses } from "@/hooks/use-insight-queries";
import { STATUS_STYLE } from "@/lib/constants";
import { formatDuration, formatNumber, formatPercent } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { HealthStatus } from "@/types/common";
import type { ProcessSummary } from "@/types/process";

const STATUS_OPTIONS = [
  { value: "critical" as HealthStatus, label: "Critical", tone: "critical" as const },
  { value: "warning" as HealthStatus, label: "Warning", tone: "warn" as const },
  { value: "normal" as HealthStatus, label: "Normal", tone: "ok" as const },
  { value: "unknown" as HealthStatus, label: "Unknown", tone: "unknown" as const },
];

export function ProcessList() {
  const [search, setSearch] = useState("");
  const [statuses, setStatuses] = useState<HealthStatus[]>([]);
  const [domains, setDomains] = useState<string[]>([]);
  const [layout, setLayout] = useState<"grid" | "table">("grid");

  const { data: domainOptions } = useProcessDomains();
  const { data, isLoading, error, refetch } = useProcesses({ search, statuses, domains });

  const hasFilters = search !== "" || statuses.length > 0 || domains.length > 0;
  const reset = () => {
    setSearch("");
    setStatuses([]);
    setDomains([]);
  };

  const counts = useMemo(() => {
    const base: Record<HealthStatus, number> = { critical: 0, warning: 0, normal: 0, unknown: 0 };
    for (const process of data ?? []) base[process.status] += 1;
    return base;
  }, [data]);

  return (
    <div className="space-y-3">
      <FilterBar hasFilters={hasFilters} onReset={reset} resultCount={data?.length}>
        <SearchField
          value={search}
          onChange={setSearch}
          placeholder="Search processes, owners, domains…"
          className="w-full sm:w-64"
        />
        <FacetFilter
          label="Status"
          icon={Gauge}
          options={STATUS_OPTIONS.map((option) => ({
            ...option,
            count: counts[option.value],
          }))}
          selected={statuses}
          onChange={setStatuses}
        />
        <FacetFilter
          label="Domain"
          icon={Layers}
          options={(domainOptions ?? []).map((domain) => ({ value: domain, label: domain }))}
          selected={domains}
          onChange={setDomains}
        />
        <ToggleGroup
          type="single"
          value={layout}
          onValueChange={(value) => value && setLayout(value as typeof layout)}
          className="ml-auto"
        >
          <ToggleGroupItem value="grid">Cards</ToggleGroupItem>
          <ToggleGroupItem value="table">Table</ToggleGroupItem>
        </ToggleGroup>
      </FilterBar>

      {isLoading && (
        <Card>
          <TableSkeleton rows={8} columns={6} />
        </Card>
      )}

      {error && <ErrorState error={error} onRetry={() => refetch()} />}

      {data?.length === 0 && (
        <EmptyState
          title="No processes match these filters"
          description="Widen the status or domain filter, or clear the search to see everything InsideMap has discovered."
          action={
            <Button size="sm" variant="secondary" onClick={reset}>
              Clear filters
            </Button>
          }
        />
      )}

      {data && data.length > 0 && layout === "grid" && (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {data.map((process) => (
            <ProcessCard key={process.id} process={process} />
          ))}
        </div>
      )}

      {data && data.length > 0 && layout === "table" && <ProcessTable processes={data} />}
    </div>
  );
}

function ProcessCard({ process }: { process: ProcessSummary }) {
  const unknown = process.status === "unknown";

  return (
    <Card className="group relative overflow-hidden transition-colors hover:border-border-strong">
      <span aria-hidden className={cn("absolute inset-x-0 top-0 h-0.5", STATUS_STYLE[process.status].dot)} />

      <div className="flex items-start justify-between gap-3 p-4 pb-3">
        <div className="min-w-0">
          <Link
            href={`/processes/${process.id}`}
            className="block truncate text-[0.8125rem] font-semibold tracking-[-0.01em] hover:text-primary hover:underline"
          >
            {process.name}
          </Link>
          <p className="mt-0.5 truncate text-2xs text-faint-foreground">
            {process.domain} · {process.owner} · {process.ownerTeam}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <StatusBadge status={process.status} />
            {process.activeSignals > 0 && (
              <Badge variant="warn" className="gap-1">
                <Radar className="size-2.5" />
                {process.activeSignals} signals
              </Badge>
            )}
            {process.openRecommendations > 0 && (
              <Badge variant="outline">{process.openRecommendations} recommendations</Badge>
            )}
          </div>
        </div>
        <HealthScore score={process.healthScore} status={process.status} />
      </div>

      <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 border-t border-border px-4 py-3">
        <Stat label="Throughput" value={unknown ? "—" : `${formatNumber(process.throughputPerMin, { compact: true })}/min`} />
        <Stat label="Avg duration" value={unknown ? "—" : formatDuration(process.avgDurationMs)} />
        <Stat
          label="Error rate"
          value={unknown ? "—" : formatPercent(process.errorRatePct, { decimals: 1 })}
          tone={(process.errorRatePct ?? 0) > 1 ? "warn" : undefined}
        />
        <div>
          <dt className="eyebrow">SLA</dt>
          <dd className="mt-0.5">{unknown ? <span className="text-xs text-faint-foreground">—</span> : <SlaMeter value={process.slaCompliancePct} />}</dd>
        </div>
      </dl>

      <div className="flex items-center gap-2 border-t border-border px-4 py-2.5">
        {process.healthSeries.length > 1 ? (
          <Sparkline
            data={process.healthSeries}
            width={80}
            height={20}
            stroke={STATUS_STYLE[process.status].chart}
          />
        ) : (
          <span className="text-2xs text-faint-foreground">No trend data</span>
        )}
        <div className="ml-auto flex items-center gap-1.5">
          <Button variant="ghost" size="xs" asChild>
            <Link href={`/events?process=${process.id}`}>
              <Activity />
              Events
            </Link>
          </Button>
          <Button variant="secondary" size="xs" asChild>
            <Link href={`/processes/${process.id}`}>Open</Link>
          </Button>
        </div>
      </div>
    </Card>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: "warn" }) {
  return (
    <div className="min-w-0">
      <dt className="eyebrow">{label}</dt>
      <dd data-numeric className={cn("mt-0.5 truncate text-xs font-medium", tone === "warn" && "text-warn")}>
        {value}
      </dd>
    </div>
  );
}

function ProcessTable({ processes }: { processes: ProcessSummary[] }) {
  return (
    <Card className="overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-xs">
          <thead className="bg-surface-sunken">
            <tr>
              {["Process", "Health", "Throughput", "Avg", "p95", "Errors", "SLA", "Signals"].map(
                (heading, index) => (
                  <th
                    key={heading}
                    className={cn(
                      "h-8 border-b border-border px-3 text-2xs font-semibold uppercase tracking-wider text-faint-foreground",
                      index === 0 ? "text-left" : "text-right",
                    )}
                  >
                    {heading}
                  </th>
                ),
              )}
            </tr>
          </thead>
          <tbody>
            {processes.map((process) => {
              const unknown = process.status === "unknown";
              return (
                <tr key={process.id} className="border-b border-border/70 last:border-b-0 hover:bg-accent/50">
                  <td className="px-3 py-2">
                    <Link href={`/processes/${process.id}`} className="flex items-center gap-2 hover:text-primary">
                      <StatusDot status={process.status} />
                      <span className="min-w-0">
                        <span className="block truncate font-medium">{process.name}</span>
                        <span className="block truncate text-2xs text-faint-foreground">{process.ownerTeam}</span>
                      </span>
                    </Link>
                  </td>
                  <td className="px-3 py-2 text-right numeric">{unknown ? "—" : process.healthScore}</td>
                  <td className="px-3 py-2 text-right numeric">
                    {unknown ? "—" : formatNumber(process.throughputPerMin, { compact: true })}
                  </td>
                  <td className="px-3 py-2 text-right numeric">
                    {unknown ? "—" : formatDuration(process.avgDurationMs)}
                  </td>
                  <td className="px-3 py-2 text-right numeric">
                    {unknown ? "—" : formatDuration(process.p95DurationMs)}
                  </td>
                  <td
                    className={cn(
                      "px-3 py-2 text-right numeric",
                      (process.errorRatePct ?? 0) > 1 && "text-warn",
                    )}
                  >
                    {unknown ? "—" : formatPercent(process.errorRatePct, { decimals: 1 })}
                  </td>
                  <td className="px-3 py-2 text-right numeric">
                    {unknown ? "—" : formatPercent(process.slaCompliancePct)}
                  </td>
                  <td className="px-3 py-2 text-right numeric">
                    {process.activeSignals > 0 ? (
                      <span className="text-warn">{process.activeSignals}</span>
                    ) : (
                      <span className="text-faint-foreground">0</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
