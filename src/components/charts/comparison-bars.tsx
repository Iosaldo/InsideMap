import { formatMetric } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { MetricUnit } from "@/types/common";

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
