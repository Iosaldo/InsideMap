import type {
  HealthStatus,
  Metric,
  TimeSeriesPoint,
  UnknownReason,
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
  /** Null while nothing probes this dependency — not zero latency. */
  latencyMs: number | null;
  /** How much of this process' latency is attributable to the dependency. */
  contributionPct: number | null;
}

/**
 * A process: what the organisation declared, plus what was observed.
 *
 * The declared half (`name`, `domain`, `owner`, `slaTargetMs`) is always
 * present. The observed half is nullable throughout, because a collector can
 * stop at any time and the console must be able to say so.
 */
export interface ProcessSummary {
  id: string;
  name: string;
  slug: string;
  domain: string;
  owner: string;
  ownerTeam: string;
  status: HealthStatus;
  /** Set only when `status` is "unknown". */
  unknownReason?: UnknownReason;
  healthScore: number | null;
  healthDelta: number | null;
  throughputPerMin: number | null;
  avgDurationMs: number | null;
  p95DurationMs: number | null;
  errorRatePct: number | null;
  /** Null when no SLA target is declared — an absent requirement, not a breach. */
  slaCompliancePct: number | null;
  slaTargetMs: number | null;
  volume24h: number | null;
  /** Counted from the platform's own store, so never unknown. */
  activeSignals: number;
  openRecommendations: number;
  healthSeries: TimeSeriesPoint[];
  lastEventAt: number | null;
}

/**
 * A node's own figures are null until the node is mapped to a scope key and
 * events carry it. A node does not inherit its process's health: showing every
 * step of a healthy map as individually verified would imply per-step telemetry
 * that does not exist.
 */
export interface ProcessNodeData extends Record<string, unknown> {
  nodeId: string;
  label: string;
  stage: ProcessStage;
  status: HealthStatus;
  healthScore?: number | null;
  latencyMs?: number | null;
  errorRatePct?: number | null;
  throughputPerMin?: number | null;
  /** Nodes that hand off to a system outside the org boundary. */
  external?: boolean;
  signalCount: number;
  /** Vendor slug when this node was derived from a source, e.g. "github". */
  source?: string;
  /** GitHub branch or tag this node is about. */
  ref?: string | null;
  refType?: string | null;
  /** Distinct icon/label for branch lifecycle events. */
  refEvent?: "create" | "delete";
  repository?: string | null;
  /** True when this step has AI-authored changes in the current window. */
  ai?: boolean;
  /** True when an AI PR reached this step without a human approval. */
  aiUnreviewed?: boolean;
}

export interface ProcessEdgeData extends Record<string, unknown> {
  volumePerMin?: number | null;
  avgTransitionMs?: number | null;
  status?: HealthStatus;
  /** Fraction of items that take this branch, for conditional splits. */
  branchShare?: number | null;
  /** True when this edge is an AI PR that merged without human review. */
  aiUnreviewed?: boolean;
}

export interface ProcessGraph {
  processId: string;
  /** Distinct GitHub branch/tag names observed on this process. */
  branches?: string[];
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
  metrics?: Metric[];
  latencySeries: TimeSeriesPoint[];
  throughputSeries: TimeSeriesPoint[];
  errorSeries: TimeSeriesPoint[];
  slaSeries?: TimeSeriesPoint[];
  stages: Array<{
    stage: ProcessStage;
    label: string;
    /** Null when no event in the stage reported a duration. */
    avgMs: number | null;
    sharePct: number | null;
    status: HealthStatus;
  }>;
}
