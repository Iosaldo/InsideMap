/**
 * Statistical primitives for the detection engine.
 *
 * Kept as free functions with no state and no dependencies so that detector
 * behaviour can be asserted directly against known values rather than inferred
 * from end-to-end runs.
 */

/**
 * Abramowitz & Stegun 7.1.26 approximation to the error function.
 * Absolute error is below 1.5e-7, which is far tighter than the precision any
 * confidence figure derived from it is reported at.
 */
export function erf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const absX = Math.abs(x);

  const t = 1 / (1 + 0.3275911 * absX);
  const y =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t +
      0.254829592) *
      t *
      Math.exp(-absX * absX);

  return sign * y;
}

/** Standard normal CDF: P(Z <= z). */
export function normalCdf(z: number): number {
  return 0.5 * (1 + erf(z / Math.SQRT2));
}

/**
 * One-sided p-value for an upper-tail test: P(Z >= z).
 *
 * Detection is always one-sided. Latency falling below baseline is good news,
 * and a two-sided test would raise an incident for it.
 */
export function upperTailPValue(z: number): number {
  return 1 - normalCdf(z);
}

export function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  let total = 0;
  for (const value of values) total += value;
  return total / values.length;
}

/**
 * Linear-interpolated quantile (the "R-7" definition, matching NumPy's default).
 *
 * p95 latency is the metric operators actually argue about, so the definition
 * used is stated explicitly rather than left to whichever library is nearest.
 */
export function quantile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  if (p <= 0) return Math.min(...values);
  if (p >= 1) return Math.max(...values);

  const sorted = [...values].sort((a, b) => a - b);
  const position = (sorted.length - 1) * p;
  const lowerIndex = Math.floor(position);
  const upperIndex = Math.ceil(position);

  const lower = sorted[lowerIndex];
  const upper = sorted[upperIndex];
  if (lower === undefined || upper === undefined) return 0;

  if (lowerIndex === upperIndex) return lower;
  return lower + (upper - lower) * (position - lowerIndex);
}

/**
 * Upper-tail z statistic for an observed proportion against a reference rate.
 *
 * Uses the reference rate in the standard error (a one-sample test) because the
 * baseline is an established long-run rate, not a second sample of equal
 * standing. A continuity correction is applied, without which small counts
 * overstate significance — precisely the regime where a false incident is most
 * likely and most expensive in operator trust.
 */
export function proportionZScore(
  successes: number,
  trials: number,
  referenceRate: number,
): number {
  if (trials <= 0) return 0;

  // A reference of exactly 0 or 1 has zero variance and would divide by zero.
  // Clamping to the resolution afforded by the sample keeps the test defined:
  // with n trials you cannot distinguish a true rate below ~1/n from zero.
  const resolution = 1 / (2 * trials);
  const p0 = Math.min(Math.max(referenceRate, resolution), 1 - resolution);

  const observed = successes / trials;
  const standardError = Math.sqrt((p0 * (1 - p0)) / trials);
  if (standardError === 0) return 0;

  // Yates continuity correction, applied toward the null and never past it.
  const rawDifference = observed - p0;
  const correction = Math.min(Math.abs(rawDifference), 1 / (2 * trials));
  const corrected = rawDifference - Math.sign(rawDifference) * correction;

  return corrected / standardError;
}

/**
 * Exponentially weighted moving statistics.
 *
 * Chosen over a fixed window because it needs O(1) state per series rather than
 * a retained buffer — the system tracks many series per tenant — and because it
 * degrades gracefully when events arrive irregularly, which they do.
 */
export interface EwmaState {
  mean: number;
  /** EWMA of squared deviation. Population variance, not sample variance. */
  variance: number;
  /** Number of observations folded in; gates confidence while still warming up. */
  count: number;
}

export function initialEwmaState(): EwmaState {
  return { mean: 0, variance: 0, count: 0 };
}

/**
 * Folds one observation into the EWMA state.
 *
 * `alpha` is the weight of the newest observation. Smaller values give a longer
 * memory and a steadier baseline; larger values adapt faster but will happily
 * absorb an ongoing incident into the "normal" it is meant to detect against.
 */
export function updateEwma(state: EwmaState, value: number, alpha: number): EwmaState {
  if (!Number.isFinite(value)) return state;

  // The first observation defines the baseline; there is nothing to blend with,
  // and starting from a mean of 0 would make sample one look like a huge spike.
  if (state.count === 0) {
    return { mean: value, variance: 0, count: 1 };
  }

  const delta = value - state.mean;
  const nextMean = state.mean + alpha * delta;
  const nextVariance = (1 - alpha) * (state.variance + alpha * delta * delta);

  return { mean: nextMean, variance: nextVariance, count: state.count + 1 };
}

export function standardDeviation(state: EwmaState): number {
  return Math.sqrt(Math.max(0, state.variance));
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}
