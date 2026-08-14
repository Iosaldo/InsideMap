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

export interface ImplementationStep {
  order: number;
  title: string;
  detail: string;
  owner: string;
  estimate: string;
}

export interface DecisionRecord {
  at: number;
  by: string;
  action: "approved" | "rejected" | "review-requested" | "commented";
  note?: string;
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
  processId: string;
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
