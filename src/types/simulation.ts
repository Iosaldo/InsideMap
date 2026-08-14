import type { MetricUnit, TimeSeriesPoint } from "./common";

export type ScenarioLeverKind =
  | "traffic-multiplier"
  | "disable-dependency"
  | "capacity-change"
  | "sla-target"
  | "remove-step"
  | "async-queue"
  | "retry-policy";

export interface ScenarioLever {
  id: string;
  kind: ScenarioLeverKind;
  label: string;
  description: string;
  /** Numeric levers carry a value; structural levers are on/off. */
  value?: number;
  min?: number;
  max?: number;
  step?: number;
  unit?: MetricUnit;
  target?: string;
  enabled: boolean;
}

export type SimulationStatus = "draft" | "queued" | "running" | "complete" | "failed";

export interface SimulatedMetric {
  key: string;
  label: string;
  unit: MetricUnit;
  baseline: number;
  simulated: number;
  /** +/- band on the simulated value. Always rendered; a projection without a band is a lie. */
  uncertainty: number;
  polarity: "higher-is-better" | "lower-is-better";
}

export interface SimulationNodeOutcome {
  nodeId: string;
  label: string;
  baselineLatencyMs: number;
  simulatedLatencyMs: number;
  saturationPct: number;
  becomesBottleneck: boolean;
}

export interface Simulation {
  id: string;
  name: string;
  description: string;
  processId: string;
  processName: string;
  status: SimulationStatus;
  createdAt: number;
  completedAt?: number;
  createdBy: string;
  runtimeSeconds: number;
  levers: ScenarioLever[];
  metrics: SimulatedMetric[];
  nodeOutcomes: SimulationNodeOutcome[];
  baselineSeries: TimeSeriesPoint[];
  simulatedSeries: TimeSeriesPoint[];
  /** Plain-language read-out. Always hedged: the model is not the system. */
  verdict: string;
  verdictLevel: "favourable" | "mixed" | "unfavourable";
  confidence: number;
  /** Assumptions the model made. Shown next to every result. */
  assumptions: string[];
  linkedRecommendationId?: string;
}
