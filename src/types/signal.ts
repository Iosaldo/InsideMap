import type { Money, Severity, TimeSeriesPoint } from "./common";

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
 * A single observation backing a signal. Evidence is always something that was
 * measured — never an inference. Inference lives in `SignalHypothesis`.
 */
export interface Evidence {
  id: string;
  statement: string;
  /** The measurement that supports the statement, rendered verbatim. */
  measurement: string;
  observedAt: number;
  source: string;
  series?: TimeSeriesPoint[];
  baseline?: number;
}

/**
 * A candidate explanation. Deliberately modelled as a ranked list of hypotheses
 * with likelihoods rather than a single "cause", because the platform only ever
 * has correlational evidence.
 */
export interface SignalHypothesis {
  id: string;
  statement: string;
  likelihood: number;
  supportingEvidenceIds: string[];
  contradictingEvidenceIds: string[];
  /** What would have to be checked to promote this from hypothesis to cause. */
  verificationStep: string;
}

export interface Signal {
  id: string;
  title: string;
  category: SignalCategory;
  severity: Severity;
  state: SignalState;
  confidence: number;
  detectedAt: number;
  lastSeenAt: number;
  durationMinutes: number;
  /** Null when correlation has not resolved a process for the condition. */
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
  detector: string;
  /** Number of times this pattern fired in the trailing 30 days. */
  recurrence: number;
  acknowledgedBy?: string;
}

export interface SignalFilters {
  search?: string;
  categories?: SignalCategory[];
  severities?: Severity[];
  states?: SignalState[];
  processIds?: string[];
  minConfidence?: number;
}
