import type { RiskScore } from "../detection/scoring";
import type { Money, Severity, TimeSeriesPoint } from "../shared/vocabulary";

/**
 * The signal model.
 *
 * A signal is a *detected* assertion: something a detector concluded from
 * observed data. The structure enforces the product's central rule — that a
 * conclusion never travels without the measurements it rests on.
 */

export type SignalCategory =
  | "anomaly"
  | "latency"
  | "failure-risk"
  | "capacity"
  | "dependency"
  | "sla"
  | "behavior-change";

export type SignalState = "active" | "acknowledged" | "resolved" | "muted";

/**
 * One measurement backing a signal.
 *
 * Evidence is always something that was measured. Inference belongs in
 * `SignalHypothesis`, and the two are kept in separate types precisely so that
 * the boundary cannot blur as the system grows.
 */
export interface Evidence {
  id: string;
  /** Plain-language reading of the measurement. */
  statement: string;
  /** The measurement itself, rendered verbatim for display. */
  measurement: string;
  observedAt: number;
  source: string;
  metric: string;
  value: number;
  baseline: number | null;
  /** Signed deviation from baseline, as a fraction. Null when no baseline exists. */
  deviation: number | null;
  series?: TimeSeriesPoint[];
}

/**
 * A candidate explanation.
 *
 * Modelled as a ranked list rather than a single "cause" because the platform
 * only ever holds correlational evidence. `verificationStep` names what a human
 * would have to check to promote a hypothesis to a cause — the system does not
 * make that promotion itself.
 */
export interface SignalHypothesis {
  id: string;
  statement: string;
  likelihood: number;
  supportingEvidenceIds: string[];
  contradictingEvidenceIds: string[];
  verificationStep: string;
}

export interface Signal {
  id: string;
  organizationId: string;
  title: string;
  category: SignalCategory;
  severity: Severity;
  state: SignalState;
  confidence: number;
  detectedAt: number;
  lastSeenAt: number;
  durationMinutes: number;
  processId: string | null;
  processName: string;
  summary: string;
  evidence: Evidence[];
  hypotheses: SignalHypothesis[];
  potentialImpact: Money;
  impactStatement: string;
  affectedDependencies: string[];
  relatedEventIds: string[];
  relatedSignalIds: string[];
  recommendationIds: string[];
  /** Which detector fired, so a noisy rule can be identified and tuned. */
  detector: string;
  /** Times this pattern fired in the trailing 30 days. */
  recurrence: number;
  acknowledgedBy?: string;
  /** The decomposed score. Persisted so a ranking can always be explained. */
  risk: RiskScore;
  /**
   * Stable identity of the underlying condition, independent of this occurrence.
   * Repeated detection of a still-open condition updates the existing signal
   * rather than creating a duplicate for an operator to dismiss.
   */
  fingerprint: string;
}

export interface SignalFilters {
  search?: string;
  categories?: SignalCategory[];
  severities?: Severity[];
  states?: SignalState[];
  processIds?: string[];
  minConfidence?: number;
}
