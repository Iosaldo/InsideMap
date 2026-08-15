import type { CanonicalEvent } from "../events/canonical-event";
import type { Severity } from "../shared/vocabulary";
import type { SignalCategory } from "../signals/signal";
import type { Baseline, BaselineMetric } from "./baseline";

/**
 * The detector contract.
 *
 * A detector is a pure function of (window, baselines) → finding. It performs no
 * I/O, allocates no identifiers and knows nothing about storage, which is what
 * lets the whole detection layer be tested by constructing inputs directly.
 */

/** Aggregate measurements computed once per window and shared by all detectors. */
export interface WindowObservations {
  eventCount: number;
  failureCount: number;
  errorRate: number;
  /** Null when no event in the window reported a duration. */
  latencyP95Ms: number | null;
  latencyMeanMs: number | null;
  throughputPerMinute: number;
  durationSampleCount: number;
}

export interface DetectionWindow {
  organizationId: string;
  /** Series identity — the thing being judged, e.g. `process:checkout`. */
  scopeKey: string;
  /** Human-readable name of the scope, used in signal titles. */
  scopeLabel: string;
  processId: string | null;
  events: readonly CanonicalEvent[];
  windowStartMs: number;
  windowEndMs: number;
  observations: WindowObservations;
}

/**
 * What the engine already knows about a condition, keyed by fingerprint.
 *
 * Detectors that require a condition to be *sustained* before speaking up need
 * to know whether they have seen it before. Tracking that centrally, rather than
 * letting each detector keep its own state, is what keeps detectors pure.
 */
export interface ConditionHistory {
  /** Consecutive prior evaluations in which this condition was present. */
  consecutiveHits: number;
  firstSeenAt: number | null;
  durationMinutes: number;
}

export const NO_CONDITION_HISTORY: ConditionHistory = Object.freeze({
  consecutiveHits: 0,
  firstSeenAt: null,
  durationMinutes: 0,
});

export interface DetectorContext {
  /** Warmed baselines for this scope, by metric. Absent when never seen before. */
  baselines: ReadonlyMap<BaselineMetric, Baseline>;
  /**
   * Business weight of this scope in [0,1] — how much of the business rides on
   * it. Supplied by configuration rather than inferred, because the system has
   * no way to learn what a process is worth.
   */
  businessImpact: number;
  /** Contractual duration target for this scope, when one is configured. */
  slaTargetMs: number | null;
  /** History of a condition the detector is considering raising. */
  history: (fingerprint: string) => ConditionHistory;
  now: number;
}

/** Evidence as a detector emits it, before identifiers are assigned. */
export interface EvidenceDraft {
  statement: string;
  measurement: string;
  metric: string;
  value: number;
  baseline: number | null;
  deviation: number | null;
  source: string;
  observedAt: number;
}

export interface HypothesisDraft {
  statement: string;
  likelihood: number;
  /** Indices into the finding's `evidence` array. Resolved to ids by the engine. */
  supportingEvidence: number[];
  contradictingEvidence: number[];
  verificationStep: string;
}

export interface DetectorFinding {
  detector: string;
  category: SignalCategory;
  severity: Severity;
  confidence: number;
  title: string;
  summary: string;
  impactStatement: string;
  evidence: EvidenceDraft[];
  hypotheses: HypothesisDraft[];
  /**
   * Stable identity of the condition — not of this occurrence. Two evaluations
   * of the same ongoing problem must produce the same fingerprint so the engine
   * updates one signal instead of manufacturing a queue of duplicates.
   */
  fingerprint: string;
  relatedEventIds: string[];
}

/**
 * The outcome of one detector evaluation.
 *
 * `observed` is the important case: the condition is present but not yet worth
 * reporting — typically because a sustain requirement is unmet. The engine must
 * still record it, otherwise a detector that waits for a second consecutive
 * window would never see a first one and could never fire at all.
 */
export type DetectorResult =
  | { kind: "none" }
  | { kind: "observed"; fingerprint: string }
  | { kind: "finding"; finding: DetectorFinding };

export const NO_DETECTION: DetectorResult = Object.freeze({ kind: "none" });

export interface Detector {
  readonly name: string;
  evaluate(window: DetectionWindow, context: DetectorContext): DetectorResult;
}

/** Computes the shared per-window measurements from raw events. */
export function computeObservations(
  events: readonly CanonicalEvent[],
  windowStartMs: number,
  windowEndMs: number,
  isFailure: (event: CanonicalEvent) => boolean,
  quantileFn: (values: readonly number[], p: number) => number,
): WindowObservations {
  const durations: number[] = [];
  let failureCount = 0;

  for (const event of events) {
    if (isFailure(event)) failureCount += 1;
    if (event.durationMs !== null && Number.isFinite(event.durationMs)) {
      durations.push(event.durationMs);
    }
  }

  const windowMinutes = Math.max((windowEndMs - windowStartMs) / 60_000, 1 / 60);

  return {
    eventCount: events.length,
    failureCount,
    errorRate: events.length === 0 ? 0 : failureCount / events.length,
    latencyP95Ms: durations.length > 0 ? quantileFn(durations, 0.95) : null,
    latencyMeanMs:
      durations.length > 0
        ? durations.reduce((total, value) => total + value, 0) / durations.length
        : null,
    throughputPerMinute: events.length / windowMinutes,
    durationSampleCount: durations.length,
  };
}
