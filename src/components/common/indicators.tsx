import { ArrowDownRight, ArrowRight, ArrowUpRight, Minus } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { InfoTooltip } from "@/components/ui/overlays";
import { confidenceBand, SEVERITY_LABEL } from "@/lib/constants";
import { formatPercent, formatSignedPercent } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { Severity, Trend, TrendPolarity } from "@/types/common";
import type { EffortLevel, ImpactLevel } from "@/types/recommendation";

/* ------------------------------------------------------------------ delta -- */

/**
 * Renders a period-over-period change and — critically — colours it by whether
 * the movement is *good*, not by whether it is up. Latency rising is red;
 * throughput rising is green. Getting this backwards is the single most common
 * way an operations dashboard misleads its reader.
 */
export function DeltaBadge({
  percent,
  direction,
  polarity = "neutral",
  className,
  showIcon = true,
}: {
  percent: number;
  direction: Trend;
  polarity?: TrendPolarity;
  className?: string;
  showIcon?: boolean;
}) {
  const Icon = direction === "up" ? ArrowUpRight : direction === "down" ? ArrowDownRight : Minus;

  const good =
    polarity === "neutral" || direction === "flat"
      ? null
      : polarity === "higher-is-better"
        ? direction === "up"
        : direction === "down";

  return (
    <span
      data-numeric
      className={cn(
        "inline-flex items-center gap-0.5 text-xs font-medium",
        good === null && "text-muted-foreground",
        good === true && "text-ok",
        good === false && "text-critical",
        className,
      )}
    >
      {showIcon && <Icon className="size-3" strokeWidth={2.5} />}
      {formatSignedPercent(percent)}
    </span>
  );
}

/* ------------------------------------------------------------- confidence -- */

/**
 * Confidence is never shown as a bare number. The band ("High", "Moderate")
 * gives an operator something they can act on without doing statistics in their
 * head, and the tooltip states what the number actually means.
 */
export function ConfidenceIndicator({
  confidence,
  className,
  variant = "default",
}: {
  confidence: number;
  className?: string;
  variant?: "default" | "compact" | "bar";
}) {
  const band = confidenceBand(confidence);
  const pct = Math.round(confidence * 100);

  if (variant === "compact") {
    return (
      <InfoTooltip
        content={`${band.label} confidence. The detector assigns ${pct}% likelihood that this pattern is real rather than noise.`}
      >
        <span
          data-numeric
          className={cn("inline-flex items-center gap-1 text-xs text-muted-foreground", className)}
        >
          <ConfidenceMeter confidence={confidence} />
          {pct}%
        </span>
      </InfoTooltip>
    );
  }

  if (variant === "bar") {
    return (
      <div className={cn("space-y-1", className)}>
        <div className="flex items-baseline justify-between">
          <span className="eyebrow">Confidence</span>
          <span data-numeric className="text-xs font-medium">
            {pct}% · {band.label}
          </span>
        </div>
        <div className="h-1 overflow-hidden rounded-full bg-muted">
          <div
            className={cn(
              "h-full rounded-full transition-[width] duration-500",
              band.tone === "ok" && "bg-ok",
              band.tone === "warn" && "bg-warn",
              band.tone === "unknown" && "bg-unknown",
            )}
            style={{ width: `${pct}%` }}
          />
        </div>
      </div>
    );
  }

  return (
    <InfoTooltip
      content={`${band.label} confidence. The detector assigns ${pct}% likelihood that this pattern is real rather than noise.`}
    >
      <span className={cn("inline-flex items-center gap-1.5", className)}>
        <ConfidenceMeter confidence={confidence} />
        <span data-numeric className="text-xs text-muted-foreground">
          {pct}% <span className="text-faint-foreground">{band.label.toLowerCase()}</span>
        </span>
      </span>
    </InfoTooltip>
  );
}

/** Four-segment meter — reads as a quantity at a glance without a chart. */
function ConfidenceMeter({ confidence }: { confidence: number }) {
  const band = confidenceBand(confidence);
  const filled = Math.max(1, Math.ceil(confidence * 4));
  return (
    <span aria-hidden className="inline-flex items-end gap-px">
      {[0, 1, 2, 3].map((i) => (
        <span
          key={i}
          className={cn(
            "w-0.5 rounded-[1px]",
            i === 0 && "h-1.5",
            i === 1 && "h-2",
            i === 2 && "h-2.5",
            i === 3 && "h-3",
            i < filled
              ? band.tone === "ok"
                ? "bg-ok"
                : band.tone === "warn"
                  ? "bg-warn"
                  : "bg-unknown"
              : "bg-border-strong",
          )}
        />
      ))}
    </span>
  );
}

/* ----------------------------------------------------------------- impact -- */

const IMPACT_VARIANT = { high: "critical", medium: "warn", low: "default" } as const;

export function ImpactIndicator({ impact, className }: { impact: ImpactLevel; className?: string }) {
  return (
    <Badge variant={IMPACT_VARIANT[impact]} className={cn("capitalize", className)}>
      {impact} impact
    </Badge>
  );
}

const EFFORT_DOTS = { low: 1, medium: 2, high: 3 } as const;

export function EffortIndicator({ effort, className }: { effort: EffortLevel; className?: string }) {
  return (
    <InfoTooltip content={`${effort[0].toUpperCase()}${effort.slice(1)} implementation effort as estimated by the owning team.`}>
      <span className={cn("inline-flex items-center gap-1 text-xs text-muted-foreground", className)}>
        <span aria-hidden className="inline-flex gap-0.5">
          {[1, 2, 3].map((i) => (
            <span
              key={i}
              className={cn(
                "size-1.5 rounded-full",
                i <= EFFORT_DOTS[effort] ? "bg-muted-foreground" : "bg-border-strong",
              )}
            />
          ))}
        </span>
        <span className="capitalize">{effort} effort</span>
      </span>
    </InfoTooltip>
  );
}

/* --------------------------------------------------------------- severity -- */

const SEVERITY_VARIANT = {
  critical: "critical",
  high: "critical",
  medium: "warn",
  low: "default",
} as const;

export function SeverityBadge({
  severity,
  className,
  uppercase = true,
}: {
  severity: Severity;
  className?: string;
  uppercase?: boolean;
}) {
  return (
    <Badge
      variant={SEVERITY_VARIANT[severity]}
      className={cn(uppercase && "uppercase tracking-wider", className)}
    >
      {SEVERITY_LABEL[severity]}
    </Badge>
  );
}

/* --------------------------------------------------- observed vs forecast -- */

/**
 * Marks a value as a model output rather than a measurement. Used everywhere a
 * projection appears next to real data, which is the boundary this product has
 * to keep visible at all times.
 */
export function ForecastTag({ className, label = "Projected" }: { className?: string; label?: string }) {
  return (
    <InfoTooltip content="This value is produced by a model, not measured. It carries uncertainty and can be wrong.">
      <Badge variant="forecast" className={cn("gap-1", className)}>
        <ArrowRight className="size-2.5" />
        {label}
      </Badge>
    </InfoTooltip>
  );
}

/** `392ms ±41ms` — a projection is never rendered without its band. */
export function UncertaintyValue({
  value,
  uncertainty,
  format,
  className,
}: {
  value: number;
  uncertainty: number;
  format: (value: number) => string;
  className?: string;
}) {
  return (
    <span data-numeric className={cn("inline-flex items-baseline gap-1", className)}>
      <span className="font-medium">{format(value)}</span>
      <span className="text-2xs text-faint-foreground">±{format(uncertainty)}</span>
    </span>
  );
}

/* -------------------------------------------------------------- sla meter -- */

/**
 * SLA compliance against its target.
 *
 * A null value means no target was declared, or nothing was measured against
 * one. That is not a breach — rendering it as 0% would invent one — so the
 * meter shows an empty track and an em dash instead.
 */
export function SlaMeter({ value, target = 99 }: { value: number | null; target?: number }) {
  if (value === null) {
    return (
      <div className="flex items-center gap-2">
        <div className="h-1 w-16 rounded-full border border-dashed border-border-strong" />
        <span className="text-xs text-faint-foreground">—</span>
      </div>
    );
  }

  const breaching = value < target;
  return (
    <div className="flex items-center gap-2">
      <div className="relative h-1 w-16 overflow-hidden rounded-full bg-muted">
        <div
          className={cn("h-full rounded-full", breaching ? "bg-warn" : "bg-ok")}
          style={{ width: `${Math.min(100, value)}%` }}
        />
        <div
          aria-hidden
          className="absolute inset-y-0 w-px bg-foreground/40"
          style={{ left: `${Math.min(100, target)}%` }}
        />
      </div>
      <span data-numeric className={cn("text-xs", breaching ? "text-warn" : "text-muted-foreground")}>
        {formatPercent(value)}
      </span>
    </div>
  );
}
