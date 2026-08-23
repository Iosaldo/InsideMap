"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, ChevronDown, ChevronUp } from "lucide-react";

import { Sparkline } from "@/components/charts/sparkline";
import { HealthBar } from "@/components/common/health-score";
import { SlaMeter } from "@/components/common/indicators";
import { ErrorState, TableSkeleton } from "@/components/common/states";
import { StatusDot } from "@/components/common/status-indicator";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableWrapper,
} from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/primitives";
import { useProcesses } from "@/hooks/use-insight-queries";
import { STATUS_STYLE } from "@/lib/constants";
import { formatDuration, formatNumber, formatPercent } from "@/lib/format";
import { cn, sortBy } from "@/lib/utils";
import type { ProcessSummary } from "@/types/process";

type SortKey = "healthScore" | "throughputPerMin" | "avgDurationMs" | "errorRatePct" | "slaCompliancePct";

const COLUMNS: Array<{ key: SortKey; label: string; hideBelow?: string }> = [
  { key: "throughputPerMin", label: "Throughput" },
  { key: "avgDurationMs", label: "Avg duration" },
  { key: "errorRatePct", label: "Error rate" },
  { key: "slaCompliancePct", label: "SLA", hideBelow: "lg" },
];

export function ProcessPerformancePanel() {
  const [scope, setScope] = useState<"attention" | "all">("attention");
  const [sort, setSort] = useState<{ key: SortKey; direction: "asc" | "desc" }>({
    key: "healthScore",
    direction: "asc",
  });

  const { data, isLoading, error, refetch } = useProcesses();

  const rows = useMemo(() => {
    if (!data) return [];
    const scoped =
      scope === "attention"
        ? data.filter((process) => process.status !== "normal")
        : data;
    return sortBy(scoped, (process) => process[sort.key] as number, sort.direction);
  }, [data, scope, sort]);

  const toggleSort = (key: SortKey) =>
    setSort((current) =>
      current.key === key
        ? { key, direction: current.direction === "asc" ? "desc" : "asc" }
        : { key, direction: key === "healthScore" ? "asc" : "desc" },
    );

  return (
    // min-w-0 is load-bearing: as a grid child this card would otherwise size to
    // its table and push the whole page into horizontal scroll on narrow screens.
    <Card className="flex h-full min-w-0 flex-col">
      <CardHeader className="flex-wrap gap-y-2">
        <CardTitle>Process Performance</CardTitle>
        <div className="flex items-center gap-2">
          <ToggleGroup
            type="single"
            value={scope}
            onValueChange={(value) => value && setScope(value as typeof scope)}
          >
            <ToggleGroupItem value="attention">Needs attention</ToggleGroupItem>
            <ToggleGroupItem value="all">All</ToggleGroupItem>
          </ToggleGroup>
          <Button variant="ghost" size="xs" asChild>
            <Link href="/processes">
              Open
              <ArrowUpRight />
            </Link>
          </Button>
        </div>
      </CardHeader>

      <div className="min-h-0 flex-1 overflow-auto">
        {isLoading && <TableSkeleton rows={6} columns={6} />}
        {error && <ErrorState error={error} onRetry={() => refetch()} compact className="m-4" />}

        {rows.length > 0 && (
          <TableWrapper>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="min-w-52">Process</TableHead>
                  <SortableHead
                    label="Health"
                    active={sort.key === "healthScore"}
                    direction={sort.direction}
                    onClick={() => toggleSort("healthScore")}
                  />
                  {COLUMNS.map((column) => (
                    <SortableHead
                      key={column.key}
                      label={column.label}
                      numeric
                      className={column.hideBelow === "lg" ? "hidden lg:table-cell" : undefined}
                      active={sort.key === column.key}
                      direction={sort.direction}
                      onClick={() => toggleSort(column.key)}
                    />
                  ))}
                  <TableHead className="hidden w-24 xl:table-cell">Trend</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((process) => (
                  <ProcessRow key={process.id} process={process} />
                ))}
              </TableBody>
            </Table>
          </TableWrapper>
        )}

        {!isLoading && !error && rows.length === 0 && (
          <p className="px-4 py-10 text-center text-xs text-muted-foreground">
            Every monitored process is healthy in this window.
          </p>
        )}
      </div>
    </Card>
  );
}

function SortableHead({
  label,
  active,
  direction,
  onClick,
  numeric,
  className,
}: {
  label: string;
  active: boolean;
  direction: "asc" | "desc";
  onClick: () => void;
  numeric?: boolean;
  className?: string;
}) {
  return (
    <TableHead numeric={numeric} className={className} aria-sort={active ? (direction === "asc" ? "ascending" : "descending") : "none"}>
      <button
        type="button"
        onClick={onClick}
        className={cn(
          "inline-flex items-center gap-0.5 rounded transition-colors hover:text-foreground",
          numeric && "flex-row-reverse",
          active && "text-foreground",
        )}
      >
        {label}
        {active ? (
          direction === "asc" ? (
            <ChevronUp className="size-3" />
          ) : (
            <ChevronDown className="size-3" />
          )
        ) : (
          <span className="size-3" />
        )}
      </button>
    </TableHead>
  );
}

function ProcessRow({ process }: { process: ProcessSummary }) {
  const unknown = process.status === "unknown";
  const errorBreach = (process.errorRatePct ?? 0) > 1;

  return (
    <TableRow interactive>
      <TableCell className="max-w-0">
        <Link href={`/processes/${process.id}`} className="group flex items-center gap-2">
          <StatusDot status={process.status} pulse={process.status === "critical"} />
          <span className="min-w-0">
            <span className="block truncate font-medium group-hover:text-primary group-hover:underline">
              {process.name}
            </span>
            <span className="block truncate text-2xs text-faint-foreground">
              {process.domain} · {process.ownerTeam}
            </span>
          </span>
          {process.activeSignals > 0 && (
            <span
              data-numeric
              className="ml-1 shrink-0 rounded bg-warn-bg px-1 text-2xs font-medium text-warn"
              title={`${process.activeSignals} active signals`}
            >
              {process.activeSignals}
            </span>
          )}
        </Link>
      </TableCell>

      <TableCell>
        <HealthBar score={process.healthScore} status={process.status} />
      </TableCell>

      <TableCell numeric>
        {unknown ? <Muted /> : `${formatNumber(process.throughputPerMin, { compact: true })}/min`}
      </TableCell>

      <TableCell numeric>{unknown ? <Muted /> : formatDuration(process.avgDurationMs)}</TableCell>

      <TableCell numeric>
        {unknown ? (
          <Muted />
        ) : (
          <span className={errorBreach ? STATUS_STYLE.warning.text : undefined}>
            {formatPercent(process.errorRatePct, { decimals: 1 })}
          </span>
        )}
      </TableCell>

      <TableCell className="hidden lg:table-cell">
        {unknown ? <Muted /> : <SlaMeter value={process.slaCompliancePct} />}
      </TableCell>

      <TableCell className="hidden xl:table-cell">
        {process.healthSeries.length > 1 ? (
          <Sparkline
            data={process.healthSeries}
            width={72}
            height={20}
            stroke={STATUS_STYLE[process.status].chart}
          />
        ) : (
          <Muted />
        )}
      </TableCell>
    </TableRow>
  );
}

function Muted() {
  return <span className="text-faint-foreground">—</span>;
}
