"use client";

import { useMemo } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import { formatMetric, formatShortDate, formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { MetricUnit, TimeSeriesPoint } from "@/types/common";

interface SeriesSpec {
  key: string;
  label: string;
  data: TimeSeriesPoint[];
  color: string;
  /** Projections render dashed and unfilled so they never read as measurements. */
  projected?: boolean;
  area?: boolean;
}

interface MetricChartProps {
  series: SeriesSpec[];
  unit: MetricUnit;
  height?: number;
  threshold?: { value: number; label: string };
  className?: string;
  showGrid?: boolean;
  showAxis?: boolean;
  /** Long windows should show dates, short windows should show clock time. */
  timeFormat?: "time" | "date" | "auto";
}

function useTimeFormatter(series: SeriesSpec[], preference: MetricChartProps["timeFormat"]) {
  return useMemo(() => {
    if (preference === "time") return formatTime;
    if (preference === "date") return formatShortDate;
    const points = series[0]?.data ?? [];
    if (points.length < 2) return formatTime;
    const span = points[points.length - 1].t - points[0].t;
    return span > 3 * 86_400_000 ? formatShortDate : formatTime;
  }, [series, preference]);
}

function ChartTooltip({
  active,
  payload,
  label,
  unit,
  formatLabel,
  series,
}: {
  active?: boolean;
  payload?: Array<{ dataKey?: string | number; value?: number | string; color?: string }>;
  label?: number | string;
  unit: MetricUnit;
  formatLabel: (ts: number) => string;
  series: SeriesSpec[];
}) {
  if (!active || !payload?.length) return null;

  return (
    <div className="rounded-md border border-border bg-popover px-2.5 py-2 shadow-overlay">
      <div className="mb-1 text-2xs text-faint-foreground">
        {typeof label === "number" ? formatLabel(label) : label}
      </div>
      <div className="space-y-0.5">
        {payload.map((entry) => {
          const spec = series.find((s) => s.key === entry.dataKey);
          return (
            <div key={String(entry.dataKey)} className="flex items-center gap-2 text-xs">
              <span
                aria-hidden
                className={cn("h-0.5 w-3 rounded-full", spec?.projected && "opacity-70")}
                style={{
                  backgroundColor: entry.color,
                  backgroundImage: spec?.projected
                    ? `repeating-linear-gradient(90deg, ${entry.color} 0 3px, transparent 3px 5px)`
                    : undefined,
                }}
              />
              <span className="text-muted-foreground">{spec?.label ?? entry.dataKey}</span>
              <span data-numeric className="ml-auto font-medium">
                {typeof entry.value === "number" ? formatMetric(entry.value, unit) : entry.value}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function MetricChart({
  series,
  unit,
  height = 180,
  threshold,
  className,
  showGrid = true,
  showAxis = true,
  timeFormat = "auto",
}: MetricChartProps) {
  const formatLabel = useTimeFormatter(series, timeFormat);

  // Recharts wants one row per x value with a column per series.
  const data = useMemo(() => {
    const byTime = new Map<number, Record<string, number>>();
    for (const spec of series) {
      for (const point of spec.data) {
        const row = byTime.get(point.t) ?? { t: point.t };
        row[spec.key] = point.value;
        byTime.set(point.t, row);
      }
    }
    return Array.from(byTime.values()).sort((a, b) => a.t - b.t);
  }, [series]);

  if (data.length === 0) {
    return (
      <div
        className={cn(
          "flex items-center justify-center rounded-md border border-dashed border-border bg-grid text-xs text-faint-foreground",
          className,
        )}
        style={{ height }}
      >
        No data in the selected window
      </div>
    );
  }

  return (
    <div className={className} style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 6, right: 4, bottom: 0, left: showAxis ? 0 : -34 }}>
          <defs>
            {series.map((spec) => (
              <linearGradient key={spec.key} id={`grad-${spec.key}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={spec.color} stopOpacity={0.2} />
                <stop offset="100%" stopColor={spec.color} stopOpacity={0} />
              </linearGradient>
            ))}
          </defs>

          {showGrid && <CartesianGrid strokeDasharray="2 4" vertical={false} />}

          <XAxis
            dataKey="t"
            type="number"
            domain={["dataMin", "dataMax"]}
            scale="time"
            tickFormatter={(value: number) => formatLabel(value)}
            tickLine={false}
            axisLine={false}
            minTickGap={44}
            hide={!showAxis}
          />
          <YAxis
            tickFormatter={(value: number) => formatMetric(value, unit)}
            tickLine={false}
            axisLine={false}
            width={54}
            hide={!showAxis}
          />

          <Tooltip
            cursor={{ stroke: "var(--border-strong)", strokeWidth: 1 }}
            content={<ChartTooltip unit={unit} formatLabel={formatLabel} series={series} />}
          />

          {threshold && (
            <ReferenceLine
              y={threshold.value}
              stroke="var(--status-warn)"
              strokeDasharray="4 4"
              strokeWidth={1}
              label={{
                value: threshold.label,
                position: "insideTopRight",
                fill: "var(--status-warn)",
                fontSize: 10,
              }}
            />
          )}

          {series.map((spec) =>
            spec.area === false ? (
              <Line
                key={spec.key}
                type="monotone"
                dataKey={spec.key}
                stroke={spec.color}
                strokeWidth={1.6}
                strokeDasharray={spec.projected ? "4 3" : undefined}
                dot={false}
                isAnimationActive={false}
              />
            ) : (
              <Area
                key={spec.key}
                type="monotone"
                dataKey={spec.key}
                stroke={spec.color}
                strokeWidth={1.6}
                strokeDasharray={spec.projected ? "4 3" : undefined}
                fill={spec.projected ? "transparent" : `url(#grad-${spec.key})`}
                dot={false}
                isAnimationActive={false}
              />
            ),
          )}
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

/* --------------------------------------------------------------- volume -- */

export function VolumeChart({
  data,
  height = 60,
  className,
}: {
  data: Array<{ t: number; total: number; failures: number; degraded: number }>;
  height?: number;
  className?: string;
}) {
  return (
    <div className={className} style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 2, right: 0, bottom: 0, left: 0 }} barCategoryGap={1}>
          <Tooltip
            cursor={{ fill: "var(--accent)" }}
            content={({ active, payload, label }) => {
              if (!active || !payload?.length) return null;
              const row = payload[0]?.payload as { total: number; failures: number; degraded: number };
              return (
                <div className="rounded-md border border-border bg-popover px-2.5 py-2 text-xs shadow-overlay">
                  <div className="mb-1 text-2xs text-faint-foreground">
                    {typeof label === "number" ? formatTime(label) : label}
                  </div>
                  <div data-numeric className="space-y-0.5">
                    <div className="flex justify-between gap-4">
                      <span className="text-muted-foreground">Events</span>
                      <span>{row.total.toLocaleString("en-GB")}</span>
                    </div>
                    <div className="flex justify-between gap-4">
                      <span className="text-warn">Degraded</span>
                      <span>{row.degraded.toLocaleString("en-GB")}</span>
                    </div>
                    <div className="flex justify-between gap-4">
                      <span className="text-critical">Failures</span>
                      <span>{row.failures.toLocaleString("en-GB")}</span>
                    </div>
                  </div>
                </div>
              );
            }}
          />
          <XAxis dataKey="t" hide />
          <Bar dataKey="total" stackId="a" fill="var(--chart-8)" opacity={0.42} radius={[1, 1, 0, 0]} isAnimationActive={false} />
          <Bar dataKey="degraded" stackId="a" fill="var(--status-warn)" isAnimationActive={false} />
          <Bar dataKey="failures" stackId="a" fill="var(--status-critical)" radius={[1, 1, 0, 0]} isAnimationActive={false} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/* ------------------------------------------------------- before / after -- */

/**
 * Baseline vs projection as paired bars. Deliberately not a line chart: these
 * are two states of the world, not a trend through time.
 */
export function ComparisonBars({
  baseline,
  simulated,
  unit,
  polarity,
  uncertainty,
}: {
  baseline: number;
  simulated: number;
  unit: MetricUnit;
  polarity: "higher-is-better" | "lower-is-better";
  uncertainty: number;
}) {
  const max = Math.max(baseline, simulated + uncertainty, 1);
  const better = polarity === "higher-is-better" ? simulated > baseline : simulated < baseline;

  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2">
        <span className="w-16 shrink-0 text-2xs text-faint-foreground">Current</span>
        <div className="h-2 flex-1 overflow-hidden rounded-sm bg-muted">
          <div className="h-full rounded-sm bg-chart-8" style={{ width: `${(baseline / max) * 100}%` }} />
        </div>
        <span data-numeric className="w-20 shrink-0 text-right text-xs">
          {formatMetric(baseline, unit)}
        </span>
      </div>
      <div className="flex items-center gap-2">
        <span className="w-16 shrink-0 text-2xs text-forecast">Projected</span>
        <div className="relative h-2 flex-1 overflow-hidden rounded-sm bg-muted">
          <div
            className={cn("h-full rounded-sm", better ? "bg-ok" : "bg-warn")}
            style={{ width: `${(simulated / max) * 100}%` }}
          />
          <div
            aria-hidden
            className="absolute inset-y-0 border-x border-dashed border-forecast/70"
            style={{
              left: `${(Math.max(0, simulated - uncertainty) / max) * 100}%`,
              width: `${((uncertainty * 2) / max) * 100}%`,
            }}
          />
        </div>
        <span data-numeric className="w-20 shrink-0 text-right text-xs font-medium">
          {formatMetric(simulated, unit)}
        </span>
      </div>
    </div>
  );
}
