"use client";

import { Info } from "lucide-react";

import { Sparkline } from "@/components/charts/sparkline";
import { DeltaBadge } from "@/components/common/indicators";
import { Card } from "@/components/ui/card";
import { InfoTooltip } from "@/components/ui/overlays";
import { formatMetric } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { Metric } from "@/types/common";

/**
 * The KPI tile.
 *
 * Reading order is fixed and deliberate: label, then value, then how it has
 * moved, then the shape of that movement. An operator scanning five of these in
 * two seconds needs the same information in the same place every time.
 */
export function MetricCard({
  metric,
  footnote,
  accent = "var(--chart-1)",
  onClick,
  className,
}: {
  metric: Metric;
  footnote?: React.ReactNode;
  accent?: string;
  onClick?: () => void;
  className?: string;
}) {
  // An unmeasured metric cannot breach a threshold. Treating null as 0 would
  // light up every "lower-is-better" tile the moment a collector went quiet.
  const breaching =
    metric.threshold != null &&
    metric.value != null &&
    (metric.polarity === "lower-is-better"
      ? metric.value > metric.threshold
      : metric.polarity === "higher-is-better"
        ? metric.value < metric.threshold
        : false);

  const Wrapper = onClick ? "button" : "div";

  return (
    <Card
      className={cn(
        "relative overflow-hidden p-0 transition-colors",
        onClick && "hover:border-border-strong",
        breaching && "border-warn-border",
        className,
      )}
    >
      <Wrapper
        {...(onClick ? { type: "button" as const, onClick } : {})}
        className={cn("block w-full p-3.5 text-left", onClick && "cursor-pointer")}
      >
        <div className="flex items-start justify-between gap-2">
          <span className="eyebrow truncate">{metric.label}</span>
          {metric.description && (
            <InfoTooltip content={metric.description}>
              <span className="-m-1 shrink-0 cursor-help p-1 text-faint-foreground transition-colors hover:text-muted-foreground">
                <Info className="size-3" />
              </span>
            </InfoTooltip>
          )}
        </div>

        <div className="mt-2 flex items-baseline gap-2">
          <span
            data-numeric
            className={cn(
              "text-[1.375rem] font-semibold leading-none tracking-[-0.02em] motion-safe:animate-value-in",
              breaching && "text-warn",
            )}
          >
            {formatMetric(metric.value, metric.unit)}
          </span>
          {metric.delta && (
            <DeltaBadge
              percent={metric.delta.percent}
              direction={metric.delta.direction}
              polarity={metric.polarity}
            />
          )}
        </div>

        <div className="mt-3 flex items-end justify-between gap-3">
          <p className="min-w-0 flex-1 text-2xs leading-4 text-muted-foreground">
            {footnote ?? metric.description?.split(".")[0]}
          </p>
          {metric.series && metric.series.length > 1 && (
            <Sparkline data={metric.series} stroke={breaching ? "var(--status-warn)" : accent} />
          )}
        </div>
      </Wrapper>
    </Card>
  );
}

/** Dense label/value/delta unit used inside panels, where a full card is too much. */
export function MetricStat({
  label,
  value,
  delta,
  polarity = "neutral",
  hint,
  className,
}: {
  label: string;
  value: React.ReactNode;
  delta?: { percent: number; direction: "up" | "down" | "flat" };
  polarity?: Metric["polarity"];
  hint?: string;
  className?: string;
}) {
  return (
    <div className={cn("min-w-0 space-y-1", className)}>
      <div className="flex items-center gap-1">
        <span className="eyebrow truncate">{label}</span>
        {hint && (
          <InfoTooltip content={hint}>
            <span className="cursor-help text-faint-foreground">
              <Info className="size-2.5" />
            </span>
          </InfoTooltip>
        )}
      </div>
      <div className="flex items-baseline gap-1.5">
        <span data-numeric className="text-sm font-semibold tracking-[-0.01em]">
          {value}
        </span>
        {delta && (
          <DeltaBadge
            percent={delta.percent}
            direction={delta.direction}
            polarity={polarity}
            showIcon={false}
            className="text-2xs"
          />
        )}
      </div>
    </div>
  );
}
