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
 * Continuous integration health.
 *
 * Why this exists rather than reusing `ErrorRateDetector`: that detector is
 * calibrated for a transactional stream — twenty events inside five minutes, and
 * a two-point rise is meaningful because the denominator is large. A repository
 * produces a handful of workflow runs an hour. Applied to CI, those gates are
 * not merely strict, they are unreachable, and the detector would report health
 * it never measured.
 *
 * So the calibration is inverted for the shape of the data: a much longer window
 * (set per scope when the repository is connected), a smaller sample floor, and
 * a *larger* required move, because with fifteen runs a single extra failure is
 * seven points and means nothing.
 *
 * It judges only events that report how work *ended* — `workflow_run`,
 * `check_run`, `deployment_status`. Correlation keeps pushes and pull requests
 * out of this scope for the same reason: they are always `success` and would
 * dilute the rate this reads.
 */

/**
 * Below this many runs the window cannot support a proportion test.
 *
 * Ten rather than the transactional detector's twenty: a six-hour window on an
 * active repository holds tens of runs, not thousands, and requiring twenty
 * would silence quieter projects entirely.
 */
const MIN_RUNS = 10;

/**
 * Absolute increase in failure rate that must be present regardless of z.
 *
 * Fifteen points, against two for transactional traffic. With a small
 * denominator one additional failure moves the rate several points on its own,
 * and a detector that fired on that would be reporting noise as an incident.
 */
const MIN_ABSOLUTE_INCREASE = 0.15;

/** z beyond which the elevation is considered statistically established. */
const Z_THRESHOLD = 2.0;

/** How much slower than baseline a pipeline must run before it is worth saying. */
const SLOWDOWN_FACTOR = 1.5;

export class CiHealthDetector implements Detector {
  readonly name = "ci-health";

  evaluate(window: DetectionWindow, context: DetectorContext): DetectorResult {
    const { observations } = window;

    if (observations.eventCount < MIN_RUNS) return NO_DETECTION;

    const baseline = context.baselines.get("error-rate");
    if (!baseline || !isWarmedUp(baseline)) return NO_DETECTION;

    const baselineRate = baseline.state.mean;
    const observedRate = observations.errorRate;
    const absoluteIncrease = observedRate - baselineRate;

    if (absoluteIncrease < MIN_ABSOLUTE_INCREASE) return NO_DETECTION;

    const z = proportionZScore(observations.failureCount, observations.eventCount, baselineRate);
    if (z < Z_THRESHOLD) return NO_DETECTION;

    const confidence = confidenceFromZScore(z, observations.eventCount);

    // A pipeline failing most of the time is a different situation from one
    // failing occasionally, so severity follows the observed rate rather than
    // the size of the move: at 80% failure nothing is getting merged.
    const severity = severityFromScore(Math.min(1, 0.35 + observedRate * 0.65));

    const evidence: EvidenceDraft[] = [
      {
        statement: `${observations.failureCount} of ${observations.eventCount} runs failed (${formatPercent(observedRate)}), against a baseline of ${formatPercent(baselineRate)}.`,
        measurement: `${observations.failureCount}/${observations.eventCount} runs over ${formatHours(window.windowStartMs, window.windowEndMs)}`,
        metric: "error-rate",
        value: round(observedRate, 4),
        baseline: round(baselineRate, 4),
        deviation: baselineRate > 0 ? round(absoluteIncrease / baselineRate, 4) : null,
        source: window.scopeLabel,
        observedAt: window.windowEndMs,
      },
      {
        statement: `The elevation is distinguishable from normal variation (z = ${z.toFixed(2)}).`,
        measurement: `z = ${z.toFixed(2)} over ${observations.eventCount} runs`,
        metric: "error-rate-z",
        value: round(z, 3),
        baseline: Z_THRESHOLD,
        deviation: null,
        source: this.name,
        observedAt: window.windowEndMs,
      },
    ];

    // Duration is stated only when the pipeline actually reported it —
    // `workflow_run` does, `check_run` and `deployment_status` may not — because
    // an invented number in evidence is worse than a missing one.
    const latencyBaseline = context.baselines.get("latency-p95");
    const observedP95 = observations.latencyP95Ms;
    const slower =
      observedP95 !== null &&
      latencyBaseline !== undefined &&
      isWarmedUp(latencyBaseline) &&
      latencyBaseline.state.mean > 0 &&
      observedP95 > latencyBaseline.state.mean * SLOWDOWN_FACTOR;

    if (observedP95 !== null) {
      evidence.push({
        statement: slower
          ? `Runs are also taking ${formatDuration(observedP95)} at p95, against a usual ${formatDuration(latencyBaseline!.state.mean)}.`
          : `Run duration at p95 was ${formatDuration(observedP95)}.`,
        measurement: `p95 ${formatDuration(observedP95)} across ${observations.durationSampleCount} timed runs`,
        metric: "latency-p95",
        value: round(observedP95, 0),
        baseline: latencyBaseline ? round(latencyBaseline.state.mean, 0) : null,
        deviation:
          latencyBaseline && latencyBaseline.state.mean > 0
            ? round(observedP95 / latencyBaseline.state.mean - 1, 3)
            : null,
        source: window.scopeLabel,
        observedAt: window.windowEndMs,
      });
    }

    const failingRuns = window.events
      .filter((event) => event.outcome === "failure" || event.outcome === "timeout")
      .slice(0, 20);

    const finding: DetectorFinding = {
      detector: this.name,
      category: "failure-risk",
      severity,
      confidence,
      title: `Pipeline failing on ${window.scopeLabel}`,
      summary:
        `${observations.failureCount} of ${observations.eventCount} runs failed ` +
        `(${formatPercent(observedRate)}) against a baseline of ${formatPercent(baselineRate)}` +
        (slower ? ", and the runs that do complete are markedly slower." : "."),
      // Stated in delivery terms rather than currency: a broken pipeline blocks
      // merges and releases, and pricing that would need a cost basis nobody has
      // configured for a repository.
      impactStatement:
        `Changes cannot be verified while the pipeline is failing at this rate. ` +
        `${observations.failureCount} run${observations.failureCount === 1 ? "" : "s"} in this window ` +
        `produced no usable result.`,
      evidence,
      hypotheses: [
        {
          statement: "A change merged into the default branch broke the build for everyone.",
          likelihood: 0.4,
          supportingEvidence: [0, 1],
          contradictingEvidence: [],
          verificationStep:
            "Check whether the failures start at one commit, and whether runs before it passed.",
        },
        {
          statement: "A dependency or external service the pipeline installs from is unavailable.",
          likelihood: 0.35,
          supportingEvidence: [0],
          contradictingEvidence: [],
          verificationStep:
            "Look at whether the failures share a step, and whether that step reaches the network.",
        },
        {
          statement: slower
            ? "The runners are saturated, so jobs are timing out rather than genuinely failing."
            : "The failures are flaky tests rather than a real regression.",
          likelihood: 0.25,
          supportingEvidence: slower && observedP95 !== null ? [2] : [0],
          contradictingEvidence: [],
          verificationStep: slower
            ? "Compare queue and execution time for the failing runs against the passing ones."
            : "Re-run a failed job unchanged and see whether it passes.",
        },
      ],
      // Scope plus detector only, so a pipeline that stays broken updates one
      // signal rather than raising a new one on every run.
      fingerprint: `${this.name}:${window.scopeKey}`,
      relatedEventIds: failingRuns.map((event) => event.id),
    };

    return { kind: "finding", finding };
  }
}

function formatPercent(rate: number): string {
  return `${(rate * 100).toFixed(rate < 0.01 ? 2 : 0)}%`;
}

function formatDuration(ms: number): string {
  const minutes = ms / 60_000;
  if (minutes < 1) return `${Math.round(ms / 1000)}s`;
  return `${minutes.toFixed(1)} min`;
}

function formatHours(start: number, end: number): string {
  const hours = (end - start) / 3_600_000;
  if (hours < 1) return `${Math.max(1, Math.round((end - start) / 60_000))} minutes`;
  return `${hours.toFixed(hours < 10 ? 1 : 0)} hours`;
}

function round(value: number, places: number): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}
