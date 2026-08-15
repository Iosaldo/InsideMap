import { isWarmedUp } from "../baseline";
import { confidenceFromZScore, severityFromScore } from "../scoring";
import { standardDeviation } from "../statistics";
import { NO_DETECTION } from "../detector";
import type {
  Detector,
  DetectorContext,
  DetectorFinding,
  DetectorResult,
  DetectionWindow,
  EvidenceDraft,
} from "../detector";

/**
 * Latency degradation.
 *
 * Compares the window's p95 duration against the learned baseline p95 using the
 * baseline's own variability as the yardstick. p95 rather than the mean, because
 * the mean hides exactly the tail that users experience as "the app is slow".
 */

/** Durations needed before a p95 is meaningful — below this it is just the max. */
const MIN_DURATION_SAMPLES = 20;

/** Relative increase required regardless of statistical significance. */
const MIN_RELATIVE_INCREASE = 0.15;

const Z_THRESHOLD = 2.0;

/**
 * Floor on the baseline's standard deviation, as a fraction of its mean.
 *
 * A series that has been unnaturally steady produces a near-zero deviation, and
 * dividing by it turns a one-millisecond wobble into an enormous z-score. The
 * floor asserts that no real latency series is more stable than this.
 */
const MIN_RELATIVE_DEVIATION = 0.05;

export class LatencyDetector implements Detector {
  readonly name = "latency-degradation";

  evaluate(window: DetectionWindow, context: DetectorContext): DetectorResult {
    const { observations } = window;
    const observed = observations.latencyP95Ms;

    if (observed === null || observations.durationSampleCount < MIN_DURATION_SAMPLES) {
      return NO_DETECTION;
    }

    const baseline = context.baselines.get("latency-p95");
    if (!baseline || !isWarmedUp(baseline)) return NO_DETECTION;

    const baselineP95 = baseline.state.mean;
    if (baselineP95 <= 0) return NO_DETECTION;

    const relativeIncrease = (observed - baselineP95) / baselineP95;
    if (relativeIncrease < MIN_RELATIVE_INCREASE) return NO_DETECTION;

    const deviation = Math.max(
      standardDeviation(baseline.state),
      baselineP95 * MIN_RELATIVE_DEVIATION,
    );
    const z = (observed - baselineP95) / deviation;
    if (z < Z_THRESHOLD) return NO_DETECTION;

    const confidence = confidenceFromZScore(z, observations.durationSampleCount);
    const severity = severityFromScore(Math.min(1, 0.25 + relativeIncrease * 0.9));

    const throughputBaseline = context.baselines.get("throughput");
    const throughputMean = throughputBaseline?.state.mean ?? null;
    // Whether traffic moved with latency is the single most useful discriminator
    // between "we are overloaded" and "something downstream got slower".
    const throughputStable =
      throughputMean !== null &&
      throughputMean > 0 &&
      Math.abs(observations.throughputPerMinute - throughputMean) / throughputMean < 0.2;

    const evidence: EvidenceDraft[] = [
      {
        statement: `p95 duration rose to ${Math.round(observed)}ms from a baseline of ${Math.round(baselineP95)}ms (+${Math.round(relativeIncrease * 100)}%).`,
        measurement: `p95 = ${Math.round(observed)}ms over ${observations.durationSampleCount} timed operations`,
        metric: "latency-p95",
        value: Math.round(observed),
        baseline: Math.round(baselineP95),
        deviation: round(relativeIncrease, 4),
        source: window.scopeLabel,
        observedAt: window.windowEndMs,
      },
      {
        statement: `The increase is ${z.toFixed(1)} standard deviations above normal variation for this series.`,
        measurement: `z = ${z.toFixed(2)}, baseline σ = ${Math.round(deviation)}ms`,
        metric: "latency-z",
        value: round(z, 3),
        baseline: Z_THRESHOLD,
        deviation: null,
        source: this.name,
        observedAt: window.windowEndMs,
      },
      {
        statement: throughputStable
          ? `Throughput held steady at ${observations.throughputPerMinute.toFixed(1)} events/min, so the slowdown is not explained by extra load.`
          : `Throughput was ${observations.throughputPerMinute.toFixed(1)} events/min over the same window.`,
        measurement: `${observations.throughputPerMinute.toFixed(1)} events/min${
          throughputMean !== null ? ` against a baseline of ${throughputMean.toFixed(1)}` : ""
        }`,
        metric: "throughput",
        value: round(observations.throughputPerMinute, 2),
        baseline: throughputMean === null ? null : round(throughputMean, 2),
        deviation:
          throughputMean !== null && throughputMean > 0
            ? round((observations.throughputPerMinute - throughputMean) / throughputMean, 4)
            : null,
        source: window.scopeLabel,
        observedAt: window.windowEndMs,
      },
    ];

    const finding: DetectorFinding = {
      detector: this.name,
      category: "latency",
      severity,
      confidence,
      title: `Latency degrading on ${window.scopeLabel}`,
      summary:
        `p95 duration increased ${Math.round(relativeIncrease * 100)}% to ${Math.round(observed)}ms ` +
        `against a ${Math.round(baselineP95)}ms baseline` +
        (throughputStable ? ", with throughput unchanged." : "."),
      impactStatement:
        `Operations on this path are taking ${Math.round(observed - baselineP95)}ms longer at the 95th percentile. ` +
        `At current volume that is roughly ${Math.round(
          ((observed - baselineP95) * observations.throughputPerMinute * 60) / 1000,
        )} seconds of additional wait per hour across all traffic.`,
      evidence,
      hypotheses: [
        {
          statement: "A downstream dependency has slowed and this process is waiting on it.",
          // Steady throughput makes saturation a much weaker explanation, so the
          // ranking shifts rather than the hypothesis list changing.
          likelihood: throughputStable ? 0.5 : 0.3,
          supportingEvidence: throughputStable ? [0, 2] : [0],
          contradictingEvidence: [],
          verificationStep:
            "Compare dependency response times over the same window against their own baselines.",
        },
        {
          statement: "Increased load has pushed this stage past its capacity.",
          likelihood: throughputStable ? 0.15 : 0.4,
          supportingEvidence: throughputStable ? [] : [2],
          contradictingEvidence: throughputStable ? [2] : [],
          verificationStep:
            "Check saturation of the worker pool or connection pool serving this stage.",
        },
        {
          statement: "A change in workload shape is making individual operations more expensive.",
          likelihood: 0.25,
          supportingEvidence: [0],
          contradictingEvidence: [],
          verificationStep:
            "Break p95 down by event type and compare the mix against the prior window.",
        },
      ],
      fingerprint: `${this.name}:${window.scopeKey}`,
      relatedEventIds: window.events
        .filter((event) => event.durationMs !== null && event.durationMs >= observed)
        .slice(0, 20)
        .map((event) => event.id),
    };

    return { kind: "finding", finding };
  }
}

function round(value: number, places: number): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}
