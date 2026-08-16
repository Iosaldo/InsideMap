import type {
  HealthStatus,
  Metric,
  TimeSeriesPoint,
} from "./common";

export type ProcessStage =
  | "ingest"
  | "validate"
  | "authorize"
  | "execute"
  | "settle"
  | "notify"
  | "complete";

export interface ProcessDependency {
  id: string;
  name: string;
  kind: "database" | "external-api" | "internal-service" | "queue" | "cache";
  status: HealthStatus;
  latencyMs: number;
  /** How much of this process' latency is attributable to the dependency. */
  contributionPct: number;
}

export interface ProcessSummary {
  id: string;
  name: string;
  slug: string;
  domain: string;
  owner: string;
  ownerTeam: string;
  status: HealthStatus;
  /**
   * Null when nothing was observed in the window.
   *
   * A process whose collector has stopped reporting has no errors, no latency
   * and no throughput. Its health is unmeasurable, which is a different
   * statement from healthy and a different statement from failing — so it is a
   * different value, not zero.
   */
  healthScore: number | null;
  healthDelta: number | null;
  throughputPerMin: number;
  /** Null when nothing in the window reported a duration. */
  avgDurationMs: number | null;
  p95DurationMs: number | null;
  errorRatePct: number;
  /** Null without a configured target: an unmeasured obligation is not a met one. */
  slaCompliancePct: number | null;
  slaTargetMs: number | null;
  volume24h: number;
  activeSignals: number;
  /** Null while the recommendations domain does not exist; never a confident 0. */
  openRecommendations: number | null;
  healthSeries: TimeSeriesPoint[];
  /** Null when the process has never been observed. */
  lastEventAt: number | null;
}

export interface ProcessNodeData extends Record<string, unknown> {
  nodeId: string;
  label: string;
  stage: ProcessStage;
  status: HealthStatus;
  healthScore: number;
  latencyMs: number;
  errorRatePct: number;
  throughputPerMin: number;
  /** Nodes that hand off to a system outside the org boundary. */
  external?: boolean;
  signalCount: number;
}

export interface ProcessEdgeData extends Record<string, unknown> {
  volumePerMin: number;
  avgTransitionMs: number;
  status: HealthStatus;
  /** Fraction of items that take this branch, for conditional splits. */
  branchShare?: number;
}

export interface ProcessGraph {
  processId: string;
  nodes: Array<{
    id: string;
    position: { x: number; y: number };
    /** Declared so React Flow can route edges without measuring first. */
    width: number;
    height: number;
    data: ProcessNodeData;
    type: "processNode";
  }>;
  edges: Array<{
    id: string;
    source: string;
    target: string;
    data: ProcessEdgeData;
    label?: string;
  }>;
}

export interface ProcessDetail extends ProcessSummary {
  description: string;
  dependencies: ProcessDependency[];
  metrics: Metric[];
  latencySeries: TimeSeriesPoint[];
  throughputSeries: TimeSeriesPoint[];
  errorSeries: TimeSeriesPoint[];
  slaSeries: TimeSeriesPoint[];
  stages: Array<{
    stage: ProcessStage;
    label: string;
    avgMs: number;
    sharePct: number;
    status: HealthStatus;
  }>;
}
