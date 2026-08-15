import { initialEwmaState, updateEwma, type EwmaState } from "./statistics";

/**
 * Baselines: the system's model of "normal" for one series.
 *
 * A baseline is scoped to an organization and a series key so that one tenant's
 * traffic can never shift another's notion of normal, and so that a healthy
 * process is not judged against a struggling one.
 */

export type BaselineMetric = "error-rate" | "latency-p95" | "throughput";

export const BASELINE_METRICS: readonly BaselineMetric[] = [
  "error-rate",
  "latency-p95",
  "throughput",
];

export interface Baseline {
  organizationId: string;
  /** Series identity, e.g. `process:checkout` or `source:stripe`. */
  scopeKey: string;
  metric: BaselineMetric;
  state: EwmaState;
  updatedAt: number;
}

/**
 * Observations must be seen this many times before the baseline is treated as
 * usable. Below it, detectors report low confidence rather than firing on what
 * is really just the absence of history.
 */
export const MIN_BASELINE_OBSERVATIONS = 5;

/** Default weight of the newest observation. */
export const DEFAULT_ALPHA = 0.2;

/**
 * Weight applied when the observation that is being folded in was itself judged
 * anomalous.
 *
 * Without this, a sustained incident walks the baseline up to meet it and the
 * signal resolves itself while the problem is still happening — the classic
 * failure mode of naive adaptive thresholds. The observation is not discarded
 * entirely, because a permanent step change *should* eventually be learned;
 * it is just learned slowly enough that a human sees it first.
 */
export const ANOMALOUS_ALPHA = 0.02;

export function createBaseline(
  organizationId: string,
  scopeKey: string,
  metric: BaselineMetric,
  at: number,
): Baseline {
  return {
    organizationId,
    scopeKey,
    metric,
    state: initialEwmaState(),
    updatedAt: at,
  };
}

export function isWarmedUp(baseline: Baseline): boolean {
  return baseline.state.count >= MIN_BASELINE_OBSERVATIONS;
}

/** Folds an observation in, damping the update when it was flagged anomalous. */
export function foldObservation(
  baseline: Baseline,
  value: number,
  at: number,
  options: { anomalous?: boolean; alpha?: number } = {},
): Baseline {
  const alpha = options.anomalous
    ? ANOMALOUS_ALPHA
    : (options.alpha ?? DEFAULT_ALPHA);

  return {
    ...baseline,
    state: updateEwma(baseline.state, value, alpha),
    updatedAt: at,
  };
}

/** Composite key used by the baseline store. */
export function baselineKey(
  organizationId: string,
  scopeKey: string,
  metric: BaselineMetric,
): string {
  return `${organizationId}|${scopeKey}|${metric}`;
}
