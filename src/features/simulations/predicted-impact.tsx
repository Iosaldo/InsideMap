"use client";

import { CircleAlert, CircleCheck, CircleDot, Info } from "lucide-react";

import { ComparisonBars, MetricChart } from "@/components/charts/metric-chart";
import { ConfidenceIndicator, ForecastTag, UncertaintyValue } from "@/components/common/indicators";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { InfoTooltip } from "@/components/ui/overlays";
import { formatDuration, formatMetric } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { SimulatedMetric, Simulation, SimulationNodeOutcome } from "@/types/simulation";

const VERDICT_STYLE = {
  favourable: { icon: CircleCheck, className: "border-ok-border bg-ok-bg text-ok", label: "Favourable" },
  mixed: { icon: CircleDot, className: "border-warn-border bg-warn-bg text-warn", label: "Mixed" },
  unfavourable: {
    icon: CircleAlert,
    className: "border-critical-border bg-critical-bg text-critical",
    label: "Unfavourable",
  },
} as const;

/**
 * The result surface.
 *
 * Every number here is a projection, and the layout is built so a reader cannot
 * mistake one for a measurement: the forecast colour, the ±band, the assumption
 * list and the verdict's hedged wording all pull in the same direction.
 */
export function PredictedImpact({
  metrics,
  nodeOutcomes,
  verdict,
  verdictLevel,
  confidence,
  assumptions,
  simulation,
  pending,
}: {
  metrics: SimulatedMetric[];
  nodeOutcomes: SimulationNodeOutcome[];
  verdict?: string | null;
  verdictLevel: Simulation["verdictLevel"];
  confidence?: number | null;
  assumptions?: string[];
  simulation?: Simulation;
  pending?: boolean;
}) {
  // A failed run has no verdict; it falls back to the neutral style rather
  // than indexing with null, and the failure reason is what the screen shows.
  const style = VERDICT_STYLE[verdictLevel ?? "mixed"];
  const VerdictIcon = style.icon;
  const bottlenecks = nodeOutcomes.filter((node) => node.becomesBottleneck);

  return (
    <div className={cn("space-y-3", pending && "opacity-60 transition-opacity")}>
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <CardTitle>Predicted impact</CardTitle>
            <ForecastTag />
          </div>
          <Badge variant="outline" className={cn("gap-1", style.className)}>
            <VerdictIcon className="size-2.5" />
            {style.label}
          </Badge>
        </CardHeader>

        <CardContent className="space-y-4 p-4">
          <p className="text-xs leading-relaxed">{verdict}</p>

          {confidence != null && <ConfidenceIndicator confidence={confidence} variant="bar" />}

          <div className="space-y-3.5 border-t border-border pt-3.5">
            {metrics.map((metric) => (
              <MetricComparison key={metric.key} metric={metric} />
            ))}
          </div>
        </CardContent>
      </Card>

      {simulation && simulation.baselineSeries.length > 1 && (
        <Card>
          <CardHeader>
            <CardTitle>Baseline vs simulated</CardTitle>
            <Legend />
          </CardHeader>
          <CardContent className="p-3">
            <MetricChart
              unit="ms"
              height={170}
              series={[
                {
                  key: "baseline",
                  label: "Observed baseline",
                  data: simulation.baselineSeries,
                  color: "var(--chart-8)",
                },
                {
                  key: "simulated",
                  label: "Simulated",
                  data: simulation.simulatedSeries,
                  color: "var(--forecast)",
                  projected: true,
                },
              ]}
            />
          </CardContent>
        </Card>
      )}

      {bottlenecks.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Constraints that bind</CardTitle>
            <span data-numeric className="text-2xs text-critical">
              {bottlenecks.length} step{bottlenecks.length === 1 ? "" : "s"}
            </span>
          </CardHeader>
          <ul className="divide-y divide-border">
            {bottlenecks.map((node) => (
              <li key={node.nodeKey} className="flex items-center gap-3 px-4 py-2.5">
                <span className="min-w-0 flex-1 truncate text-xs font-medium">{node.label}</span>
                <span data-numeric className="shrink-0 text-2xs text-muted-foreground">
                  {formatDuration(node.baselineLatencyMs)} → {formatDuration(node.simulatedLatencyMs)}
                </span>
                <span className="flex w-24 shrink-0 items-center gap-1.5">
                  <span className="h-1 flex-1 overflow-hidden rounded-full bg-muted">
                    <span
                      className={cn(
                        "block h-full rounded-full",
                        node.saturation > 0.9 ? "bg-critical" : "bg-warn",
                      )}
                      style={{ width: `${Math.min(100, Math.round(node.saturation * 100))}%` }}
                    />
                  </span>
                  <span data-numeric className="w-8 text-right text-2xs">
                    {Math.round(node.saturation * 100)}%
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {assumptions && assumptions.length > 0 && (
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <Info className="size-3.5 text-muted-foreground" />
              <CardTitle>Model assumptions</CardTitle>
            </div>
          </CardHeader>
          <CardContent className="p-4">
            <p className="mb-2 text-2xs leading-relaxed text-muted-foreground">
              The result above holds only while these hold. Where reality diverges, so will the prediction.
            </p>
            <ul className="space-y-1.5">
              {assumptions.map((assumption) => (
                <li key={assumption} className="flex gap-2 text-xs leading-relaxed text-muted-foreground">
                  <span aria-hidden className="mt-1.5 size-1 shrink-0 rounded-full bg-border-strong" />
                  {assumption}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function MetricComparison({ metric }: { metric: SimulatedMetric }) {
  const change =
    metric.baseline === 0 ? 0 : ((metric.simulated - metric.baseline) / metric.baseline) * 100;
  const better =
    metric.polarity === "higher-is-better"
      ? metric.simulated > metric.baseline
      : metric.simulated < metric.baseline;
  const meaningful = Math.abs(change) >= 1;

  return (
    <div>
      <div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-xs font-medium">{metric.label}</span>
        <span className="flex items-baseline gap-2">
          <UncertaintyValue
            value={metric.simulated}
            uncertainty={metric.uncertainty}
            format={(value) => formatMetric(value, metric.unit)}
            className="text-forecast"
          />
          <InfoTooltip
            content={
              meaningful
                ? `Change against the observed baseline of ${formatMetric(metric.baseline, metric.unit)}.`
                : "Inside the noise floor — the model does not consider this a real change."
            }
          >
            <span
              data-numeric
              className={cn(
                "cursor-help text-2xs font-medium",
                !meaningful ? "text-faint-foreground" : better ? "text-ok" : "text-critical",
              )}
            >
              {change > 0 ? "+" : ""}
              {change.toFixed(1)}%
            </span>
          </InfoTooltip>
        </span>
      </div>
      <ComparisonBars
        baseline={metric.baseline}
        simulated={metric.simulated}
        unit={metric.unit}
        polarity={metric.polarity}
        uncertainty={metric.uncertainty}
      />
    </div>
  );
}

function Legend() {
  return (
    <ul className="flex items-center gap-3 text-2xs text-faint-foreground">
      <li className="flex items-center gap-1">
        <span aria-hidden className="h-0.5 w-3 rounded-full bg-chart-8" />
        Observed
      </li>
      <li className="flex items-center gap-1">
        <span
          aria-hidden
          className="h-0.5 w-3 rounded-full"
          style={{
            backgroundImage:
              "repeating-linear-gradient(90deg, var(--forecast) 0 3px, transparent 3px 5px)",
          }}
        />
        Simulated
      </li>
    </ul>
  );
}
