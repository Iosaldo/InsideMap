/**
 * The projection model.
 *
 * An M/M/1 queue: one server, Poisson arrivals, exponential service times. It is
 * chosen because it is *legible* — every number it produces can be traced back
 * to two observed quantities and one formula a reader can check — not because it
 * is the most accurate model available. An operator deciding whether to double
 * traffic is better served by a simple model whose assumptions are stated than
 * by an opaque one whose output they cannot argue with.
 *
 * What the model says, in one line: as utilisation approaches 1, waiting time
 * goes to infinity. That non-linearity is the entire reason to simulate rather
 * than extrapolate — doubling traffic on a system at 40% utilisation is
 * uneventful, and doubling it at 55% is an outage, and no linear projection
 * shows the difference.
 *
 * Everything here is a projection. Nothing in this file may be presented as a
 * measurement, and every result carries the assumptions it rests on.
 */

/** What was actually observed, and is being projected from. */
export interface Baseline {
  /** Requests per second, from observed event volume over the window. */
  arrivalRatePerSecond: number;
  /** Mean service time in milliseconds, from observed durations. */
  serviceTimeMs: number;
  /** How many observations the two figures above rest on. */
  sampleSize: number;
  /** Standard deviation of observed durations, in milliseconds. */
  serviceTimeStdDevMs: number;
}

/** The scenario, as multipliers on the baseline. */
export interface Scenario {
  /** 2 means "twice today's traffic". 1 leaves arrivals unchanged. */
  trafficMultiplier: number;
  /**
   * Capacity relative to today. 2 means "twice the servers", which halves
   * service time per unit of work in this single-queue approximation.
   */
  capacityMultiplier: number;
  /** Milliseconds removed from the path, e.g. by dropping a synchronous call. */
  latencyReductionMs: number;
}

export interface Projection {
  /** Utilisation. Deliberately not clamped: 1.4 is the finding. */
  utilisation: number;
  /**
   * Mean response time, service plus queueing.
   *
   * Null when the queue is unstable (utilisation >= 1). There is no finite
   * answer, and returning a large number instead would let a screen render a
   * bad-but-survivable figure for a system that does not reach steady state at
   * all.
   */
  responseTimeMs: number | null;
  /** Absolute +/- band on `responseTimeMs`. Null whenever the value is. */
  uncertaintyMs: number | null;
  /** True when the queue does not reach steady state under this scenario. */
  unstable: boolean;
}

/**
 * Utilisation below which the model is worth trusting.
 *
 * Above it, M/M/1's response time is dominated by the 1/(1-ρ) term, and small
 * errors in the observed service time produce enormous errors in the output.
 * The result is still returned — it is the honest reading of the model — but the
 * confidence attached to it drops sharply, and the caveat is stated.
 */
export const HIGH_UTILISATION = 0.8;

/** Below this many observations, a baseline is too thin to project from. */
export const MIN_SAMPLE_SIZE = 30;

/**
 * Projects one scenario from one baseline.
 *
 * Both inputs are required and neither is invented. A caller with no observed
 * baseline must not reach this function — see `canProject`.
 */
export function project(baseline: Baseline, scenario: Scenario): Projection {
  const serviceTimeMs = Math.max(
    1,
    baseline.serviceTimeMs / scenario.capacityMultiplier - scenario.latencyReductionMs,
  );

  const arrivalRate = baseline.arrivalRatePerSecond * scenario.trafficMultiplier;
  const serviceRate = 1000 / serviceTimeMs;
  const utilisation = arrivalRate / serviceRate;

  if (utilisation >= 1) {
    // The queue grows without bound. Saying so is more useful than any number.
    return { utilisation, responseTimeMs: null, uncertaintyMs: null, unstable: true };
  }

  // M/M/1 mean response time: W = 1 / (mu - lambda), in seconds.
  const responseTimeMs = (1 / (serviceRate - arrivalRate)) * 1000;

  return {
    utilisation,
    responseTimeMs,
    uncertaintyMs: uncertaintyFor(baseline, scenario, utilisation, responseTimeMs),
    unstable: false,
  };
}

/**
 * The uncertainty band, built from three sources that each widen it.
 *
 * It is computed rather than assumed because a fixed +/-10% would be a decoration:
 * it would not grow when the sample is thin, when the scenario extrapolates far
 * from what was observed, or when the queue approaches saturation — which are
 * exactly the three cases where the number should be trusted least.
 */
function uncertaintyFor(
  baseline: Baseline,
  scenario: Scenario,
  utilisation: number,
  responseTimeMs: number,
): number {
  // 1. Sampling error in the observed service time. Standard error of the mean,
  //    expressed as a fraction of the mean.
  const standardError =
    baseline.serviceTimeMs > 0 && baseline.sampleSize > 0
      ? baseline.serviceTimeStdDevMs / Math.sqrt(baseline.sampleSize) / baseline.serviceTimeMs
      : 0.5;

  // 2. Extrapolation distance. Projecting at today's traffic is interpolation;
  //    projecting at four times today's is a claim about a system nobody has
  //    observed, and the band should say so.
  const extrapolation = Math.abs(Math.log(Math.max(0.01, scenario.trafficMultiplier))) * 0.15;

  // 3. Proximity to saturation, where the model's own sensitivity explodes. The
  //    1/(1-rho) term means a 1% error in service time becomes a 20% error in
  //    response time at rho = 0.95.
  const saturationPenalty = utilisation > HIGH_UTILISATION ? (utilisation - HIGH_UTILISATION) * 2 : 0;

  const fraction = Math.min(1, standardError + extrapolation + saturationPenalty);
  return responseTimeMs * fraction;
}

export type ProjectionRefusal =
  | { canProject: true }
  | { canProject: false; reason: "no_observed_baseline" | "sample_too_small"; detail: string };

/**
 * Whether there is enough observed data to project from at all.
 *
 * This is the guard that keeps the product honest. A simulation run against a
 * process with no events would produce a smooth, plausible curve built entirely
 * from defaults — the most dangerous possible output, because it looks exactly
 * like a real result. Refusing is the only correct answer.
 */
export function canProject(baseline: Baseline | null): ProjectionRefusal {
  if (baseline === null || baseline.sampleSize === 0) {
    return {
      canProject: false,
      reason: "no_observed_baseline",
      detail:
        "No events have been observed for this process, so there is no baseline to project from.",
    };
  }

  if (baseline.sampleSize < MIN_SAMPLE_SIZE) {
    return {
      canProject: false,
      reason: "sample_too_small",
      detail:
        `Only ${baseline.sampleSize} observations are available; at least ${MIN_SAMPLE_SIZE} are ` +
        "needed before a projection means anything.",
    };
  }

  return { canProject: true };
}

/**
 * How much to trust the result, 0..1.
 *
 * Falls with a thin sample, with distance from observed conditions, and with
 * proximity to saturation — the same three things that widen the band, because
 * they are the same three weaknesses.
 */
export function confidenceFor(baseline: Baseline, scenario: Scenario, projection: Projection): number {
  if (projection.unstable) {
    // The finding — "this saturates" — is robust even when the magnitude is not.
    return 0.5;
  }

  const sampleQuality = Math.min(1, baseline.sampleSize / (MIN_SAMPLE_SIZE * 10));
  const extrapolationPenalty = Math.min(
    0.5,
    Math.abs(Math.log(Math.max(0.01, scenario.trafficMultiplier))) * 0.2,
  );
  const saturationPenalty =
    projection.utilisation > HIGH_UTILISATION ? (projection.utilisation - HIGH_UTILISATION) * 1.5 : 0;

  return round(clamp01(0.5 + sampleQuality * 0.45 - extrapolationPenalty - saturationPenalty), 2);
}

/**
 * The assumptions this model makes, in the words an operator would need.
 *
 * Returned with every result and rendered beside it. A verdict read without
 * these is a verdict that sounds like a measurement — the schema keeps them on
 * the row for the same reason.
 */
export function assumptionsFor(baseline: Baseline, scenario: Scenario): string[] {
  const assumptions = [
    "Modelled as a single M/M/1 queue: one server, random arrivals, exponentially distributed service times.",
    `Baseline taken from ${baseline.sampleSize} observed events; service time averaged ${Math.round(
      baseline.serviceTimeMs,
    )}ms.`,
    "Downstream dependencies are assumed to scale with the process; a dependency that saturates first is not modelled.",
    "No caching, batching or retry behaviour is modelled.",
  ];

  if (scenario.trafficMultiplier !== 1) {
    assumptions.push(
      `Traffic is assumed to scale uniformly by ${scenario.trafficMultiplier}×; a change in the mix of requests is not modelled.`,
    );
  }

  if (scenario.capacityMultiplier !== 1) {
    assumptions.push(
      `Capacity is assumed to scale linearly by ${scenario.capacityMultiplier}×, with no coordination overhead.`,
    );
  }

  return assumptions;
}

/**
 * The plain-language read-out.
 *
 * Deliberately hedged everywhere. The model is not the system, and a verdict
 * that reads as a prediction rather than a projection is the failure this whole
 * module is written to avoid.
 */
export function verdictFor(
  projection: Projection,
  baselineResponseMs: number,
): { verdict: string; level: "favourable" | "mixed" | "unfavourable" } {
  if (projection.unstable) {
    return {
      level: "unfavourable",
      verdict:
        `Under this scenario the model does not reach a steady state — utilisation reaches ` +
        `${Math.round(projection.utilisation * 100)}%, so queueing grows without bound. ` +
        "Treat this as a capacity limit to investigate, not as a predicted latency.",
    };
  }

  const responseTimeMs = projection.responseTimeMs ?? baselineResponseMs;
  const change = (responseTimeMs - baselineResponseMs) / baselineResponseMs;
  const band = projection.uncertaintyMs ?? 0;

  // When the band spans the baseline, the model cannot distinguish the scenario
  // from no change, and saying "12% faster" would be reading noise.
  if (Math.abs(responseTimeMs - baselineResponseMs) < band) {
    return {
      level: "mixed",
      verdict:
        "The projected change is smaller than the model's own uncertainty, so this scenario " +
        "cannot be distinguished from leaving things as they are.",
    };
  }

  if (change < -0.05) {
    return {
      level: "favourable",
      verdict:
        `The model projects response time falling roughly ${Math.round(Math.abs(change) * 100)}%, ` +
        `to about ${Math.round(responseTimeMs)}ms ±${Math.round(band)}ms, at ` +
        `${Math.round(projection.utilisation * 100)}% utilisation.`,
    };
  }

  if (change > 0.05) {
    const nearLimit = projection.utilisation > HIGH_UTILISATION;
    return {
      level: nearLimit ? "unfavourable" : "mixed",
      verdict:
        `The model projects response time rising roughly ${Math.round(change * 100)}%, to about ` +
        `${Math.round(responseTimeMs)}ms ±${Math.round(band)}ms, at ` +
        `${Math.round(projection.utilisation * 100)}% utilisation.` +
        (nearLimit
          ? " That is close enough to saturation that the figure is sensitive to small errors in the baseline."
          : ""),
    };
  }

  return {
    level: "mixed",
    verdict: `The model projects little change, holding around ${Math.round(responseTimeMs)}ms ±${Math.round(band)}ms.`,
  };
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function round(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}
