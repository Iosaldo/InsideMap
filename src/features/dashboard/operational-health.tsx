"use client";

import { MetricChart } from "@/components/charts/metric-chart";
import { HealthScore } from "@/components/common/health-score";
import { DeltaBadge } from "@/components/common/indicators";
import { CardSkeleton, ErrorState } from "@/components/common/states";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { InfoTooltip } from "@/components/ui/overlays";
import { useOperationalHealth } from "@/hooks/use-insight-queries";
import { formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { OperationalHealth } from "@/types/overview";

const STATUS_TONE = {
  healthy: "text-ok",
  "healthy-with-risks": "text-warn",
  degraded: "text-warn",
  critical: "text-critical",
  unknown: "text-muted-foreground",
} as const;

/**
 * What to say when the platform will not score the operation.
 *
 * Phrased as a statement about our own visibility, not about the customer's
 * systems — we do not know that anything is wrong, and saying so would be the
 * same overreach in the opposite direction.
 */
const UNKNOWN_COPY = {
  no_events_observed: {
    headline: "No events observed yet",
    detail:
      "Nothing has been reported for this organisation, so there is nothing to score. Connect an integration to start collecting.",
  },
  collector_stopped_reporting: {
    headline: "Collectors have stopped reporting",
    detail:
      "This organisation has reported events before, but none in the last 24 hours. The score is withheld rather than assumed — check the integration before treating this as calm.",
  },
} as const;

export function OperationalHealthPanel() {
  const { data, isLoading, error, refetch } = useOperationalHealth();

  if (isLoading) return <CardSkeleton height={168} />;
  if (error) return <ErrorState error={error} onRetry={() => refetch()} compact />;
  if (!data) return null;

  // A missing score is rendered as missing. Substituting a number here — 0, or
  // last known, or 100 — is exactly the failure this product is built to catch,
  // and it would be catching it everywhere except on its own dashboard.
  if (data.score === null) return <UnknownHealth data={data} />;

  const delta = data.previousScore === null ? null : data.score - data.previousScore;
  const deltaPercent =
    delta === null || data.previousScore === null || data.previousScore === 0
      ? null
      : delta / data.previousScore;

  return (
    <Card className="flex h-full min-w-0 flex-col">
      <CardHeader>
        <div className="flex items-center gap-2">
          <CardTitle>Operational Health</CardTitle>
          <InfoTooltip content="A weighted composite of reliability, latency, SLA adherence, capacity headroom and observability coverage across every monitored process.">
            <span className="cursor-help text-2xs text-faint-foreground underline decoration-dotted underline-offset-2">
              composite
            </span>
          </InfoTooltip>
        </div>
        <span className="text-2xs text-faint-foreground">Updated continuously</span>
      </CardHeader>

      <CardContent className="flex flex-1 flex-col gap-4 p-4">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-4">
          <div className="flex items-center gap-3.5">
            <HealthScore score={data.score} size="lg" hideValue />
            <div className="space-y-1">
              <div className="flex items-baseline gap-2">
                <span data-numeric className="text-2xl font-semibold leading-none tracking-[-0.02em]">
                  {data.score}
                </span>
                <span className="text-sm text-faint-foreground">/ 100</span>
              </div>
              <p className={cn("text-xs font-medium", STATUS_TONE[data.status])}>{data.statusLabel}</p>
              {deltaPercent !== null && delta !== null && (
                <DeltaBadge
                  percent={deltaPercent}
                  direction={delta > 0 ? "up" : delta < 0 ? "down" : "flat"}
                  polarity="higher-is-better"
                />
              )}
            </div>
          </div>

          <dl className="grid grid-cols-2 gap-x-6 gap-y-2.5 sm:grid-cols-4 lg:ml-auto">
            <Reference label="Current" value={data.score} emphasis />
            <Reference label="Previous period" value={data.previousScore} />
            <Reference label="7-day average" value={data.average7d} />
            <Reference label="30-day average" value={data.average30d} />
          </dl>
        </div>

        <div className="min-h-0 flex-1">
          <MetricChart
            series={[
              {
                key: "health",
                label: "Health score",
                data: data.series,
                color: "var(--chart-1)",
              },
            ]}
            unit="score"
            height={132}
            threshold={{ value: 80, label: "Attention threshold" }}
          />
        </div>

        <ContributionBreakdown contributions={data.contributions} />
      </CardContent>
    </Card>
  );
}

/**
 * The panel when no score can honestly be given.
 *
 * Deliberately not a skeleton or an empty state: nothing is loading and nothing
 * is missing from the screen. The platform knows something specific — that it
 * cannot see the operation — and says it.
 */
function UnknownHealth({ data }: { data: OperationalHealth }) {
  const copy = UNKNOWN_COPY[data.unknownReason ?? "no_events_observed"];

  return (
    <Card className="flex h-full min-w-0 flex-col">
      <CardHeader>
        <div className="flex items-center gap-2">
          <CardTitle>Operational Health</CardTitle>
          <InfoTooltip content="A score is withheld when there is not enough observed data to compute one. Silence is not treated as health.">
            <span className="cursor-help text-2xs text-faint-foreground underline decoration-dotted underline-offset-2">
              composite
            </span>
          </InfoTooltip>
        </div>
        <span className="text-2xs text-faint-foreground">Awaiting data</span>
      </CardHeader>

      <CardContent className="flex flex-1 flex-col justify-center gap-2 p-4">
        <div className="flex items-baseline gap-2">
          <span data-numeric className="text-2xl font-semibold leading-none tracking-[-0.02em] text-muted-foreground">
            —
          </span>
          <span className="text-sm text-faint-foreground">/ 100</span>
        </div>
        <p className="text-xs font-medium text-warn">{copy.headline}</p>
        <p className="max-w-prose text-xs leading-relaxed text-muted-foreground">{copy.detail}</p>
      </CardContent>
    </Card>
  );
}

function Reference({
  label,
  value,
  emphasis,
}: {
  label: string;
  /** Null renders as an em dash — the figure is unavailable, not zero. */
  value: number | null;
  emphasis?: boolean;
}) {
  return (
    <div>
      <dt className="eyebrow whitespace-nowrap">{label}</dt>
      <dd
        data-numeric
        className={cn("mt-0.5 text-sm tabular-nums", emphasis ? "font-semibold" : "text-muted-foreground")}
      >
        {value === null ? "—" : formatNumber(value, { decimals: value % 1 === 0 ? 0 : 1 })}
      </dd>
    </div>
  );
}

/**
 * The score alone is not actionable — an operator needs to know which dimension
 * dragged it down. Contribution is weight × score so the bars are comparable.
 */
function ContributionBreakdown({
  contributions,
}: {
  contributions: Array<{ key: string; label: string; score: number; weight: number; delta: number }>;
}) {
  return (
    <div className="space-y-2 border-t border-border pt-3">
      <p className="eyebrow">Score contributions</p>
      <ul className="grid gap-x-6 gap-y-2 sm:grid-cols-2 xl:grid-cols-3">
        {contributions.map((item) => {
          const worst = item.delta <= -5;
          return (
            <li key={item.key} className="flex items-center gap-2.5">
              <span className="w-28 shrink-0 truncate text-xs text-muted-foreground">{item.label}</span>
              <div className="h-1 flex-1 overflow-hidden rounded-full bg-muted">
                <div
                  className={cn(
                    "h-full rounded-full transition-[width] duration-500",
                    item.score >= 90 ? "bg-ok" : item.score >= 80 ? "bg-chart-1" : "bg-warn",
                  )}
                  style={{ width: `${item.score}%` }}
                />
              </div>
              <span data-numeric className="w-6 shrink-0 text-right text-xs tabular-nums">
                {item.score}
              </span>
              <span
                data-numeric
                className={cn(
                  "w-10 shrink-0 text-right text-2xs tabular-nums",
                  worst ? "text-critical" : item.delta < 0 ? "text-warn" : "text-muted-foreground",
                )}
              >
                {item.delta > 0 ? "+" : ""}
                {item.delta.toFixed(1)}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
