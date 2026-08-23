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
  value: number | null;
  minValue: number | null;
  maxValue: number | null;
  step: number | null;
  unit: string | null;
  target: string | null;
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
  nodeKey: string;
  label: string;
  baselineLatencyMs: number;
  simulatedLatencyMs: number;
  /** 0..1, and allowed to exceed 1 — a node at 140% is the finding, not an error. */
  saturation: number;
  becomesBottleneck: boolean;
}

export interface Simulation {
  id: string;
  name: string;
  description: string | null;
  /** Null when the process this ran against has since been deleted. */
  processId: string | null;
  processName: string;
  status: SimulationStatus;
  createdAt: number;
  completedAt: number | null;
  createdByName: string;
  runtimeSeconds: number;
  levers: ScenarioLever[];
  metrics: SimulatedMetric[];
  nodeOutcomes: SimulationNodeOutcome[];
  baselineSeries: TimeSeriesPoint[];
  simulatedSeries: TimeSeriesPoint[];
  /**
   * Plain-language read-out. Always hedged: the model is not the system.
   *
   * Null on a failed run — there is no verdict to give when the model declined
   * to run, and an empty string would render as a blank conclusion rather than
   * as an absent one.
   */
  verdict: string | null;
  verdictLevel: "favourable" | "mixed" | "unfavourable" | null;
  confidence: number | null;
  /** Assumptions the model made. Shown next to every result. */
  assumptions: string[];
  /**
   * Why a run produced nothing, when `status` is "failed".
   *
   * A simulation the platform refused to make is kept rather than discarded: it
   * is the answer to "why is there no simulation for this process?", and the
   * reason is what an operator acts on.
   */
  failureReason: string | null;
  linkedRecommendationId: string | null;
}
