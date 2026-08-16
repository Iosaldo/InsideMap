import { computeObservations, type WindowObservations } from "../detection/detector";
import { quantile } from "../detection/statistics";
import { isFailureOutcome, type CanonicalEvent } from "../events/canonical-event";
import type { Signal } from "../signals/signal";
import type { HealthStatus, TimeSeriesPoint } from "../shared/vocabulary";
import { round, statusFromScore, type HealthContribution } from "./health";
import { isOpen, splitIntoBuckets } from "./processes";
import type {
  EmergingRiskModel,
  MetricModel,
  OperationalHealthModel,
  ProcessSummaryModel,
} from "./read-models";

/**
 * The overview: the estate in five numbers, its composite health, and what is
 * emerging inside it.
 *
 * Everything here is an aggregate of values computed elsewhere in this module —
 * nothing is measured twice by a second code path. When the console's KPI row
 * and its process table disagree, that is a bug; keeping them derived from one
 * set of observations is how the bug is made impossible rather than caught.
 */

const OVERVIEW_SERIES_BUCKETS = 24;
const MAX_RISKS = 8;

export function buildOverviewKpis(params: {
  events: readonly CanonicalEvent[];
  previousEvents: readonly CanonicalEvent[];
  signals: readonly Signal[];
  windowStartMs: number;
  windowEndMs: number;
}): MetricModel[] {
  const windowMs = params.windowEndMs - params.windowStartMs;

  const current = observe(params.events, params.windowStartMs, params.windowEndMs);
  const previous = observe(
    params.previousEvents,
    params.windowStartMs - windowMs,
    params.windowStartMs,
  );

  const buckets = splitIntoBuckets(
    params.events,
    params.windowStartMs,
    params.windowEndMs,
    OVERVIEW_SERIES_BUCKETS,
  );

  const openSignals = params.signals.filter(isOpen);

  return [
    metric({
      key: "events-processed",
      label: "Events processed",
      unit: "count",
      polarity: "neutral",
      value: current.eventCount,
      previousValue: previous.eventCount,
      series: buckets.map((bucket) => ({
        t: Math.round(bucket.from),
        value: bucket.events.length,
      })),
      description: "Events ingested and normalised in the selected window.",
    }),
    metric({
      key: "error-rate",
      label: "Error rate",
      unit: "percent",
      polarity: "lower-is-better",
      value: current.eventCount === 0 ? null : round(current.errorRate * 100, 2),
      previousValue: previous.eventCount === 0 ? null : round(previous.errorRate * 100, 2),
      series: buckets.map((bucket) => ({
        t: Math.round(bucket.from),
        value:
          bucket.events.length === 0
            ? 0
            : round(
                (bucket.events.filter((event) => isFailureOutcome(event.outcome)).length /
                  bucket.events.length) *
                  100,
                2,
              ),
      })),
      description: "Share of operations that failed or timed out. Retries are not failures.",
    }),
    metric({
      key: "latency-p95",
      label: "p95 latency",
      unit: "ms",
      polarity: "lower-is-better",
      value: current.latencyP95Ms !== null ? round(current.latencyP95Ms, 1) : null,
      previousValue: previous.latencyP95Ms !== null ? round(previous.latencyP95Ms, 1) : null,
      description: "95th percentile across every operation that reported a duration.",
    }),
    metric({
      key: "throughput",
      label: "Throughput",
      unit: "per-minute",
      polarity: "neutral",
      value: round(current.throughputPerMinute, 2),
      previousValue: round(previous.throughputPerMinute, 2),
      description: "Events per minute across the estate.",
    }),
    metric({
      key: "open-signals",
      label: "Open signals",
      unit: "count",
      polarity: "lower-is-better",
      value: openSignals.length,
      previousValue: null,
      description: "Active or acknowledged. Resolved and muted signals are excluded.",
    }),
  ];
}

/**
 * Composite health across the estate.
 *
 * Weighted by each process's configured business impact, so a failing
 * peripheral job cannot drag the headline number down as hard as a failing
 * revenue path — and cannot be hidden by one either.
 *
 * Processes that reported nothing are **excluded from the average and listed by
 * id**. Averaging them in as zero would invent a crisis; averaging them in as
 * 100 would hide one. Naming them is the only honest option.
 */
export function buildOperationalHealth(params: {
  summaries: readonly ProcessSummaryModel[];
  events: readonly CanonicalEvent[];
  previousSummaryScores: ReadonlyMap<string, number | null>;
  businessImpactByProcessId: ReadonlyMap<string, number>;
  windowStartMs: number;
  windowEndMs: number;
}): OperationalHealthModel {
  const measurable = params.summaries.filter((summary) => summary.healthScore !== null);
  const unmeasurable = params.summaries
    .filter((summary) => summary.healthScore === null)
    .map((summary) => summary.id);

  const score = weightedMean(
    measurable.map((summary) => ({
      value: summary.healthScore as number,
      weight: params.businessImpactByProcessId.get(summary.id) ?? 0.5,
    })),
  );

  const previousValues = [...params.previousSummaryScores.entries()]
    .filter((entry): entry is [string, number] => entry[1] !== null)
    .map(([processId, value]) => ({
      value,
      weight: params.businessImpactByProcessId.get(processId) ?? 0.5,
    }));

  const buckets = splitIntoBuckets(
    params.events,
    params.windowStartMs,
    params.windowEndMs,
    OVERVIEW_SERIES_BUCKETS,
  );

  const series: TimeSeriesPoint[] = [];
  for (const bucket of buckets) {
    if (bucket.events.length === 0) continue;
    const observations = observe(bucket.events, bucket.from, bucket.to);
    series.push({
      t: Math.round(bucket.from),
      value: round((1 - observations.errorRate) * 100, 1),
    });
  }

  return {
    score,
    previousScore: weightedMean(previousValues),
    status: statusOf(score, unmeasurable.length, params.summaries.length),
    series,
    contributions: aggregateContributions(measurable, params.businessImpactByProcessId),
    unmeasurableProcessIds: unmeasurable,
  };
}

/**
 * Emerging risks — the open signals worth a decision now.
 *
 * Ranked by the stored risk score rather than by severity alone, because
 * severity says how bad the class of problem is and the score says how much this
 * particular one deserves an operator's next hour.
 */
export function buildEmergingRisks(signals: readonly Signal[]): EmergingRiskModel[] {
  return signals
    .filter(isOpen)
    .slice()
    .sort((a, b) => b.risk.finalScore - a.risk.finalScore || b.detectedAt - a.detectedAt)
    .slice(0, MAX_RISKS)
    .map((signal) => ({
      id: `risk_${signal.id}`,
      signalId: signal.id,
      severity: signal.severity,
      processId: signal.processId,
      processName: signal.processName,
      headline: signal.title,
      detail: signal.summary,
      confidence: signal.confidence,
      detectedAt: signal.detectedAt,
      potentialImpact: signal.potentialImpact,
      velocity: velocityOf(signal),
    }));
}

// ---------------------------------------------------------------------------

function observe(
  events: readonly CanonicalEvent[],
  from: number,
  to: number,
): WindowObservations {
  return computeObservations(
    events,
    from,
    to,
    (event) => isFailureOutcome(event.outcome),
    quantile,
  );
}

function metric(params: {
  key: string;
  label: string;
  unit: MetricModel["unit"];
  polarity: MetricModel["polarity"];
  value: number | null;
  previousValue: number | null;
  series?: TimeSeriesPoint[];
  description: string;
}): MetricModel {
  const { value, previousValue } = params;

  const delta =
    value !== null && previousValue !== null
      ? {
          absolute: round(value - previousValue, 2),
          // A move away from zero is unbounded, so percent change is reported
          // only when there is a non-zero base to compare against.
          percent: previousValue === 0 ? 0 : round((value - previousValue) / previousValue, 4),
          direction: directionOf(value - previousValue),
        }
      : undefined;

  return {
    key: params.key,
    label: params.label,
    value,
    unit: params.unit,
    polarity: params.polarity,
    delta,
    series: params.series,
    description: params.description,
  };
}

function directionOf(change: number): "up" | "down" | "flat" {
  if (change > 0) return "up";
  if (change < 0) return "down";
  return "flat";
}

function weightedMean(
  entries: readonly { value: number; weight: number }[],
): number | null {
  if (entries.length === 0) return null;
  const weightTotal = entries.reduce((total, entry) => total + entry.weight, 0);
  if (weightTotal <= 0) return null;
  const weighted = entries.reduce((total, entry) => total + entry.value * entry.weight, 0);
  return round(weighted / weightTotal, 1);
}

/**
 * Estate status.
 *
 * `unknown` when nothing at all is measurable, and — deliberately — never better
 * than `warning` while any process is unmeasurable, however healthy the rest
 * are. A green headline over a dead collector is the exact failure this product
 * exists to refuse.
 */
function statusOf(
  score: number | null,
  unmeasurableCount: number,
  totalCount: number,
): HealthStatus {
  if (score === null) return "unknown";
  if (unmeasurableCount > 0 && unmeasurableCount === totalCount) return "unknown";

  const derived = statusFromScore(score);
  if (unmeasurableCount > 0 && derived === "normal") return "warning";
  return derived;
}

function aggregateContributions(
  summaries: readonly ProcessSummaryModel[],
  businessImpactByProcessId: ReadonlyMap<string, number>,
): HealthContribution[] {
  // Reliability is the only dimension every process always has, so the estate
  // rolls up on that single axis rather than pretending to average dimensions
  // that only some processes carry.
  const entries = summaries.map((summary) => ({
    value: Math.max(0, 1 - summary.errorRatePct / 100),
    weight: businessImpactByProcessId.get(summary.id) ?? 0.5,
  }));

  const reliability = weightedMean(entries);
  if (reliability === null) return [];

  return [
    {
      key: "reliability",
      label: "Reliability",
      score: reliability,
      weight: 1,
    },
  ];
}

/**
 * How fast the underlying indicator is moving, as a fraction per hour.
 *
 * Derived from the largest deviation the signal cites over how long it has been
 * open. Null when the signal carries no deviation or has not been open long
 * enough for a rate to mean anything — a velocity computed over four minutes is
 * noise wearing a unit.
 */
function velocityOf(signal: Signal): number | null {
  const deviations = signal.evidence
    .map((item) => item.deviation)
    .filter((deviation): deviation is number => deviation !== null && Number.isFinite(deviation));

  if (deviations.length === 0 || signal.durationMinutes < 5) return null;

  const peak = deviations.reduce(
    (largest, deviation) => (Math.abs(deviation) > Math.abs(largest) ? deviation : largest),
    0,
  );

  return round(peak / (signal.durationMinutes / 60), 4);
}
