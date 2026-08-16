import { clamp } from "../detection/statistics";
import type { WindowObservations } from "../detection/detector";
import type { HealthStatus } from "../shared/vocabulary";
import type { Severity } from "../shared/vocabulary";

/**
 * Health scoring.
 *
 * A health score is a *detected* assertion — a reading taken from observed data
 * — so it obeys the same rule every other detected value obeys here: it never
 * appears without the components that produced it, and it is never invented
 * when the inputs are missing.
 *
 * The one property worth stating outright: **a silent collector scores
 * `unknown`, not 100 and not 0.** A process that reported nothing has no
 * errors, no latency and no throughput, and rendering that as perfect health is
 * the single most damaging lie a monitoring product can tell. `score` is `null`
 * in that case, and callers must render it as unmeasurable.
 */

export type HealthDimension = "reliability" | "latency" | "signals";

export interface HealthContribution {
  key: HealthDimension;
  label: string;
  /** 0..1, higher is healthier. */
  score: number;
  /** Share of the final score this dimension carried, after redistribution. */
  weight: number;
}

export interface HealthReading {
  /** 0..100, or null when nothing was observed and health is unmeasurable. */
  score: number | null;
  status: HealthStatus;
  contributions: HealthContribution[];
  /** Events the reading rests on. Zero is why `score` is null. */
  sampleCount: number;
  method: "weighted-geometric-mean";
}

/**
 * Components are floored before aggregation.
 *
 * A geometric mean collapses to zero if any single factor is zero, which would
 * let one saturated dimension erase everything else the reading knows. The floor
 * bounds how far a single component can drag the result — the same reasoning,
 * and the same constant, as `scoring.ts`.
 */
const COMPONENT_FLOOR = 0.05;

/**
 * Base weights.
 *
 * Reliability leads because a failed operation is a failed operation regardless
 * of how quickly it failed. Signal pressure is weighted lowest of the three: it
 * is derived from detections that already rest on the other two, so weighting it
 * highly would count the same evidence twice.
 */
const BASE_WEIGHTS: Readonly<Record<HealthDimension, number>> = Object.freeze({
  reliability: 0.5,
  latency: 0.3,
  signals: 0.2,
});

const LABELS: Readonly<Record<HealthDimension, string>> = Object.freeze({
  reliability: "Reliability",
  latency: "Latency against SLA",
  signals: "Signal pressure",
});

/** Below this the process is degraded; below the second, it is failing. */
const WARNING_THRESHOLD = 85;
const CRITICAL_THRESHOLD = 60;

/**
 * Open signals that would, on their own, take signal pressure to zero.
 *
 * Expressed in severity-weighted units rather than a raw count so that one
 * critical signal is not cancelled out by the absence of low ones.
 */
const SIGNAL_SATURATION = 4;

const SEVERITY_PRESSURE: Readonly<Record<Severity, number>> = Object.freeze({
  low: 0.25,
  medium: 0.5,
  high: 1,
  critical: 2,
});

export interface HealthInputs {
  observations: WindowObservations;
  /** Null when the process has no configured SLA — latency then has no reference. */
  slaTargetMs: number | null;
  openSignalSeverities: readonly Severity[];
}

/**
 * Computes a health reading.
 *
 * Dimensions without a reference point are dropped and their weight is
 * redistributed across the rest, rather than scored as zero or as perfect. A
 * process with no SLA target is not unhealthy for lacking one, and it is not
 * healthy for lacking one either — the question simply does not apply.
 */
export function computeHealth(inputs: HealthInputs): HealthReading {
  const { observations, slaTargetMs, openSignalSeverities } = inputs;

  if (observations.eventCount === 0) {
    return {
      score: null,
      status: "unknown",
      contributions: [],
      sampleCount: 0,
      method: "weighted-geometric-mean",
    };
  }

  const applicable: Array<{ key: HealthDimension; score: number }> = [
    { key: "reliability", score: clamp(1 - observations.errorRate, 0, 1) },
  ];

  if (slaTargetMs !== null && slaTargetMs > 0 && observations.latencyP95Ms !== null) {
    // Full marks at or under target, decaying to zero at twice the target.
    const ratio = observations.latencyP95Ms / slaTargetMs;
    applicable.push({ key: "latency", score: clamp(2 - ratio, 0, 1) });
  }

  const pressure = openSignalSeverities.reduce(
    (total, severity) => total + SEVERITY_PRESSURE[severity],
    0,
  );
  applicable.push({ key: "signals", score: clamp(1 - pressure / SIGNAL_SATURATION, 0, 1) });

  const weightTotal = applicable.reduce((total, entry) => total + BASE_WEIGHTS[entry.key], 0);

  const contributions: HealthContribution[] = applicable.map((entry) => ({
    key: entry.key,
    label: LABELS[entry.key],
    score: entry.score,
    weight: BASE_WEIGHTS[entry.key] / weightTotal,
  }));

  /**
   * Weighted geometric mean, not a weighted average.
   *
   * An average lets a healthy dimension pay for a broken one: a process failing
   * 60% of its operations while answering quickly scores the same as one with
   * mild problems everywhere, and reads as a warning rather than an outage. The
   * geometric mean refuses that trade — a component near zero pulls the result
   * down however comfortable the others are. `scoring.ts` reached the same
   * conclusion for risk, and health is the same kind of claim.
   */
  const score =
    contributions.reduce(
      (product, entry) => product * Math.max(entry.score, COMPONENT_FLOOR) ** entry.weight,
      1,
    ) * 100;

  return {
    score: round(score, 1),
    status: statusFromScore(score),
    contributions,
    sampleCount: observations.eventCount,
    method: "weighted-geometric-mean",
  };
}

export function statusFromScore(score: number): HealthStatus {
  if (score < CRITICAL_THRESHOLD) return "critical";
  if (score < WARNING_THRESHOLD) return "warning";
  return "normal";
}

/**
 * SLA compliance — the share of operations that finished inside the target.
 *
 * Null rather than 100 when no target is configured or nothing reported a
 * duration: an unmeasured obligation is not a met obligation.
 */
export function slaCompliancePct(
  durations: readonly number[],
  slaTargetMs: number | null,
): number | null {
  if (slaTargetMs === null || slaTargetMs <= 0 || durations.length === 0) return null;
  const within = durations.filter((duration) => duration <= slaTargetMs).length;
  return round((within / durations.length) * 100, 1);
}

export function round(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}
