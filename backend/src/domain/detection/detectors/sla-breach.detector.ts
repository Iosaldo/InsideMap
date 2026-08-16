import { severityFromScore } from "../scoring";
import { NO_DETECTION } from "../detector";
import type {
  Detector,
  DetectorContext,
  DetectorFinding,
  DetectorResult,
  DetectionWindow,
} from "../detector";

/**
 * SLA breach risk.
 *
 * The only detector that measures against a promise rather than against history.
 * A baseline says what is *usual*; an SLA says what was *agreed*. A process can
 * be perfectly consistent and still be in breach, which is invisible to every
 * other detector here.
 *
 * It requires the breach to persist across consecutive evaluations before
 * firing. A contractual target is a sustained-performance claim, so a single
 * unlucky window is not a breach — and paging someone for one destroys trust in
 * the alert far faster than it protects the SLA.
 */

const REQUIRED_CONSECUTIVE_WINDOWS = 2;

/** Enough timed operations for the compliance fraction to mean something. */
const MIN_DURATION_SAMPLES = 10;

/** Fraction of operations that must complete within target. */
const COMPLIANCE_TARGET = 0.95;

export class SlaBreachDetector implements Detector {
  readonly name = "sla-breach-risk";

  evaluate(window: DetectionWindow, context: DetectorContext): DetectorResult {
    const slaTargetMs = context.slaTargetMs;
    if (slaTargetMs === null || slaTargetMs <= 0) return NO_DETECTION;

    const timed = window.events.filter(
      (event) => event.durationMs !== null && Number.isFinite(event.durationMs),
    );
    if (timed.length < MIN_DURATION_SAMPLES) return NO_DETECTION;

    const withinTarget = timed.filter((event) => (event.durationMs ?? 0) <= slaTargetMs).length;
    const compliance = withinTarget / timed.length;

    if (compliance >= COMPLIANCE_TARGET) return NO_DETECTION;

    const fingerprint = `${this.name}:${window.scopeKey}`;
    const history = context.history(fingerprint);

    // Sustain gate. Reporting the condition as `observed` rather than staying
    // silent is what lets the engine count this window, so that a breach which
    // persists into the next one can actually fire.
    if (history.consecutiveHits + 1 < REQUIRED_CONSECUTIVE_WINDOWS) {
      return { kind: "observed", fingerprint };
    }

    const shortfall = COMPLIANCE_TARGET - compliance;
    const severity = severityFromScore(Math.min(1, 0.4 + shortfall * 2.5));

    const breaching = timed.length - withinTarget;

    const finding: DetectorFinding = {
      detector: this.name,
      category: "sla",
      severity,
      // Compliance is a direct measurement against a fixed target, not an
      // inference from a noisy baseline, so confidence is high and is limited
      // only by sample size rather than by statistical uncertainty.
      confidence: Math.min(0.95, 0.6 + Math.min(timed.length / 100, 0.35)),
      title: `SLA compliance below target on ${window.scopeLabel}`,
      summary:
        `${(compliance * 100).toFixed(1)}% of operations completed within the ${slaTargetMs}ms target, ` +
        `against a ${(COMPLIANCE_TARGET * 100).toFixed(0)}% commitment, sustained across ` +
        `${history.consecutiveHits + 1} consecutive windows.`,
      impactStatement:
        `${breaching} of ${timed.length} operations breached the ${slaTargetMs}ms target in this window. ` +
        `Compliance is ${(shortfall * 100).toFixed(1)} points below commitment.`,
      evidence: [
        {
          statement: `Compliance was ${(compliance * 100).toFixed(1)}% against a ${(COMPLIANCE_TARGET * 100).toFixed(0)}% target.`,
          measurement: `${withinTarget} of ${timed.length} operations within ${slaTargetMs}ms`,
          metric: "sla-compliance",
          value: round(compliance, 4),
          baseline: COMPLIANCE_TARGET,
          deviation: round(-shortfall / COMPLIANCE_TARGET, 4),
          source: window.scopeLabel,
          observedAt: window.windowEndMs,
        },
        {
          statement: `The breach has persisted across ${history.consecutiveHits + 1} consecutive evaluation windows.`,
          measurement:
            history.firstSeenAt !== null
              ? `First observed at ${new Date(history.firstSeenAt).toISOString()}`
              : `First observed in this window`,
          metric: "breach-persistence",
          value: history.consecutiveHits + 1,
          baseline: REQUIRED_CONSECUTIVE_WINDOWS,
          deviation: null,
          source: this.name,
          observedAt: window.windowEndMs,
        },
      ],
      hypotheses: [
        {
          statement: "Latency has degraded enough that the tail now crosses the target.",
          likelihood: 0.55,
          supportingEvidence: [0],
          contradictingEvidence: [],
          verificationStep:
            "Check whether a latency-degradation signal exists for the same scope and window.",
        },
        {
          statement: "The SLA target no longer reflects what this process can deliver.",
          likelihood: 0.25,
          supportingEvidence: [1],
          contradictingEvidence: [],
          verificationStep:
            "Compare the target against the p95 baseline over the trailing 30 days.",
        },
        {
          statement: "A subset of operations is disproportionately slow and dominating the tail.",
          likelihood: 0.2,
          supportingEvidence: [0],
          contradictingEvidence: [],
          verificationStep: "Group breaching operations by event type and entity.",
        },
      ],
      fingerprint,
      relatedEventIds: timed
        .filter((event) => (event.durationMs ?? 0) > slaTargetMs)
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
