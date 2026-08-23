import type { MetricUnit, Money, Severity } from "./common";

export type RecommendationStatus =
  | "proposed"
  | "under-review"
  | "approved"
  | "rejected"
  | "implemented";

export type EffortLevel = "low" | "medium" | "high";

export type ImpactLevel = "low" | "medium" | "high";

export interface ProjectedMetric {
  key: string;
  label: string;
  unit: MetricUnit;
  current: number;
  projected: number;
  /** Model uncertainty on the projected value, as an absolute +/- band. */
  uncertainty: number;
  polarity: "higher-is-better" | "lower-is-better";
}

export interface RecommendationRisk {
  id: string;
  statement: string;
  likelihood: Severity;
  mitigation: string;
}

/**
 * The projected effect of a change.
 *
 * `uncertainty` is required, not optional. The API never omits it, and a
 * projection rendered as a single number is read as a measurement — which for a
 * forecast is a promise the platform cannot keep.
 */

export interface ImplementationStep {
  order: number;
  title: string;
  detail: string;
  /** Null when nobody has been assigned yet — not an empty person. */
  owner: string | null;
  estimate: string | null;
}

export interface DecisionRecord {
  at: number;
  by: string;
  action: "approved" | "rejected" | "review-requested" | "commented";
  note: string | null;
}

export interface Recommendation {
  id: string;
  title: string;
  status: RecommendationStatus;
  impact: ImpactLevel;
  effort: EffortLevel;
  risk: Severity;
  confidence: number;
  /** Expected relative improvement, expressed as a range because it is a forecast. */
  improvementRange: [number, number];
  /** Null when the process this was raised against has since been deleted. */
  processId: string | null;
  processName: string;
  createdAt: number;
  problem: string;
  reasoning: string;
  proposedSolution: string;
  implementationSteps: ImplementationStep[];
  projectedMetrics: ProjectedMetric[];
  risks: RecommendationRisk[];
  evidenceSignalIds: string[];
  evidenceStatements: string[];
  estimatedSavings: Money;
  decisions: DecisionRecord[];
  linkedSimulationId?: string;
  category: string;
}

export interface RecommendationFilters {
  search?: string;
  statuses?: RecommendationStatus[];
  impacts?: ImpactLevel[];
  efforts?: EffortLevel[];
  processIds?: string[];
}
