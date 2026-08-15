import { isWarmedUp } from "../baseline";
import { confidenceFromZScore, severityFromScore } from "../scoring";
import { proportionZScore } from "../statistics";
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
 * Error-rate elevation.
 *
 * Tests the window's failure proportion against the learned baseline rate with a
 * one-sample proportion test. Two gates keep it from crying wolf:
 *
 *  - a minimum sample size, because three failures out of four events is a
 *    coin-flip masquerading as an outage; and
 *  - a minimum absolute increase, because with enough traffic a rise from 0.40%
 *    to 0.44% is statistically overwhelming and operationally meaningless.
 *
 * The second gate is the one that usually gets omitted, and it is the reason
 * high-volume services drown in alerts nobody reads.
 */

/** Below this many events, the window cannot support a proportion test. */
const MIN_EVENTS = 20;

/** Absolute increase in error rate that must be present regardless of z. */
const MIN_ABSOLUTE_INCREASE = 0.02;

/** z beyond which the elevation is considered statistically established. */
const Z_THRESHOLD = 2.0;

export class ErrorRateDetector implements Detector {
  readonly name = "error-rate-elevation";

  evaluate(window: DetectionWindow, context: DetectorContext): DetectorResult {
    const { observations } = window;

    if (observations.eventCount < MIN_EVENTS) return NO_DETECTION;

    const baseline = context.baselines.get("error-rate");
    if (!baseline || !isWarmedUp(baseline)) return NO_DETECTION;

    const baselineRate = baseline.state.mean;
    const observedRate = observations.errorRate;
    const absoluteIncrease = observedRate - baselineRate;

    if (absoluteIncrease < MIN_ABSOLUTE_INCREASE) return NO_DETECTION;

    const z = proportionZScore(
      observations.failureCount,
      observations.eventCount,
      baselineRate,
    );
    if (z < Z_THRESHOLD) return NO_DETECTION;

    const confidence = confidenceFromZScore(z, observations.eventCount);

    // Severity scales with how far the rate moved relative to where it was, not
    // with the raw increase: doubling from 1% to 2% is a different event from
    // moving 40% to 41%, even though both are "+1 point".
    const relativeIncrease =
      baselineRate > 0 ? absoluteIncrease / baselineRate : absoluteIncrease / MIN_ABSOLUTE_INCREASE;
    const severity = severityFromScore(
      Math.min(1, 0.3 + relativeIncrease * 0.25 + observedRate * 0.5),
    );

    const evidence: EvidenceDraft[] = [
      {
        statement: `Error rate rose to ${formatPercent(observedRate)} against a baseline of ${formatPercent(baselineRate)}.`,
        measurement: `${observations.failureCount} failures in ${observations.eventCount} events (${formatPercent(observedRate)})`,
        metric: "error-rate",
        value: round(observedRate, 4),
        baseline: round(baselineRate, 4),
        deviation: baselineRate > 0 ? round(absoluteIncrease / baselineRate, 4) : null,
        source: window.scopeLabel,
        observedAt: window.windowEndMs,
      },
      {
        statement: `The elevation is statistically distinguishable from normal variation (z = ${z.toFixed(2)}).`,
        measurement: `z = ${z.toFixed(2)} over ${observations.eventCount} events`,
        metric: "error-rate-z",
        value: round(z, 3),
        baseline: Z_THRESHOLD,
        deviation: null,
        source: this.name,
        observedAt: window.windowEndMs,
      },
    ];

    // Throughput is included as evidence because it discriminates between the
    // two explanations below — and because a hypothesis with no way to be
    // checked is not worth stating.
    evidence.push({
      statement: `Throughput over the same window was ${observations.throughputPerMinute.toFixed(1)} events/min.`,
      measurement: `${observations.eventCount} events over ${formatMinutes(window.windowStartMs, window.windowEndMs)}`,
      metric: "throughput",
      value: round(observations.throughputPerMinute, 2),
      baseline: context.baselines.get("throughput")?.state.mean ?? null,
      deviation: null,
      source: window.scopeLabel,
      observedAt: window.windowEndMs,
    });

    const finding: DetectorFinding = {
      detector: this.name,
      category: "failure-risk",
      severity,
      confidence,
      title: `Error rate elevated on ${window.scopeLabel}`,
      summary:
        `Failures reached ${formatPercent(observedRate)} of traffic against a baseline of ` +
        `${formatPercent(baselineRate)}, across ${observations.eventCount} events.`,
      impactStatement:
        `Approximately ${observations.failureCount} operations failed in this window. ` +
        `If the rate holds, roughly ${Math.round(observations.throughputPerMinute * observedRate * 60)} ` +
        `per hour will fail.`,
      evidence,
      hypotheses: [
        {
          statement: "A dependency used by this process has begun returning errors.",
          likelihood: 0.45,
          supportingEvidence: [0, 1],
          contradictingEvidence: [],
          verificationStep:
            "Compare the failure timestamps against dependency health for the same window.",
        },
        {
          statement: "A recent deployment changed behaviour for a subset of requests.",
          likelihood: 0.3,
          supportingEvidence: [0],
          contradictingEvidence: [],
          verificationStep:
            "Check whether the elevation starts at a deployment boundary for this service.",
        },
        {
          statement: "Traffic composition shifted toward inputs that were already failing.",
          likelihood: 0.25,
          supportingEvidence: [2],
          contradictingEvidence: [],
          verificationStep:
            "Break the failure count down by event type and compare with the prior window.",
        },
      ],
      // Scope plus detector, deliberately excluding anything that changes as the
      // incident evolves, so re-evaluation updates one signal.
      fingerprint: `${this.name}:${window.scopeKey}`,
      relatedEventIds: window.events
        .filter((event) => event.outcome === "failure" || event.outcome === "timeout")
        .slice(0, 20)
        .map((event) => event.id),
    };

    return { kind: "finding", finding };
  }
}

function formatPercent(rate: number): string {
  return `${(rate * 100).toFixed(rate < 0.01 ? 2 : 1)}%`;
}

function formatMinutes(start: number, end: number): string {
  const minutes = Math.max(1, Math.round((end - start) / 60_000));
  return `${minutes} minute${minutes === 1 ? "" : "s"}`;
}

function round(value: number, places: number): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}
