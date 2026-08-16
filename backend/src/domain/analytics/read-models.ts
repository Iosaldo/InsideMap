import type { HealthStatus, Money, Severity, TimeSeriesPoint } from "../shared/vocabulary";
import type { EventOutcome, EventSeverity } from "../events/canonical-event";
import type { HealthContribution } from "./health";

/**
 * Read models — the shapes the console consumes.
 *
 * They mirror `src/types/*` in the frontend, with one systematic difference:
 * **anything unmeasured is `null` here, never a substituted zero.** The frontend
 * currently types several of these as non-nullable numbers and must widen them;
 * the alternative — inventing a value at the boundary — would put the lie inside
 * the API instead of removing it.
 *
 * Fields whose domain does not exist yet (a process's open recommendation count,
 * for instance) are **absent** rather than zero, for the same reason. An absent
 * field is a question the client can choose not to ask; a zero is an answer.
 */

export interface ProcessSummaryModel {
  id: string;
  name: string;
  slug: string;
  domain: string;
  owner: string;
  ownerTeam: string;
  status: HealthStatus;
  /** Null when nothing was observed in the window — see `computeHealth`. */
  healthScore: number | null;
  /** Change against the preceding window of equal length. Null if either is unmeasurable. */
  healthDelta: number | null;
  throughputPerMin: number;
  avgDurationMs: number | null;
  p95DurationMs: number | null;
  errorRatePct: number;
  slaCompliancePct: number | null;
  slaTargetMs: number | null;
  volume24h: number;
  activeSignals: number;
  healthSeries: TimeSeriesPoint[];
  lastEventAt: number | null;
}

export interface ProcessDetailModel extends ProcessSummaryModel {
  description: string;
  businessImpact: number;
  latencySeries: TimeSeriesPoint[];
  throughputSeries: TimeSeriesPoint[];
  errorSeries: TimeSeriesPoint[];
  /** The decomposition behind `healthScore`, so the number can be argued with. */
  healthContributions: HealthContribution[];
  /** Sources that delivered events for this process in the window. */
  sources: string[];
}

export interface ProcessOptionModel {
  id: string;
  name: string;
  status: HealthStatus;
}

export interface EventBucketModel {
  /** Bucket start, epoch ms. */
  t: number;
  total: number;
  failures: number;
  degraded: number;
}

export interface EventFacetsModel {
  sources: string[];
  types: string[];
  processIds: string[];
}

export interface MetricModel {
  key: string;
  label: string;
  value: number | null;
  unit: "count" | "ms" | "percent" | "ratio" | "per-minute" | "score";
  polarity: "higher-is-better" | "lower-is-better" | "neutral";
  delta?: {
    absolute: number;
    percent: number;
    direction: "up" | "down" | "flat";
  };
  series?: TimeSeriesPoint[];
  description?: string;
}

export interface OperationalHealthModel {
  score: number | null;
  previousScore: number | null;
  status: HealthStatus;
  series: TimeSeriesPoint[];
  contributions: HealthContribution[];
  /** Processes that reported nothing in the window, and are therefore unmeasurable. */
  unmeasurableProcessIds: string[];
}

export interface EmergingRiskModel {
  id: string;
  signalId: string;
  severity: Severity;
  processId: string | null;
  processName: string;
  headline: string;
  detail: string;
  confidence: number;
  detectedAt: number;
  potentialImpact: Money;
  /** Movement of the underlying indicator, as a fraction per hour. */
  velocity: number | null;
}

export type IntegrationState = "connected" | "degraded" | "error" | "disconnected";

export interface IntegrationModel {
  id: string;
  name: string;
  vendor: string;
  category: string;
  state: IntegrationState;
  health: HealthStatus;
  description: string;
  connectedAt: number | null;
  lastEventAt: number | null;
  eventsProcessed24h: number;
  eventsProcessedTotal: number;
  errorRatePct: number | null;
  /** Seconds between source timestamp and platform receipt, p95 over the window. */
  ingestLagSeconds: number | null;
  mappedProcesses: string[];
}

export type SearchGroup = "process" | "signal" | "event";

export interface SearchResultModel {
  id: string;
  group: SearchGroup;
  title: string;
  subtitle: string;
  /** Where the console should navigate. */
  href: string;
  /** What matched, so a result that looks unrelated can be explained. */
  matchedOn: string;
}

export interface EventListItemModel {
  id: string;
  timestamp: number;
  receivedAt: number;
  type: string;
  source: string;
  processId: string | null;
  outcome: EventOutcome;
  severity: EventSeverity;
  durationMs: number | null;
  correlationId: string | null;
  message: string;
  entityType: string | null;
  entityId: string | null;
}

export interface EventDetailModel extends EventListItemModel {
  payload: Record<string, unknown>;
  metadata: Record<string, unknown>;
  processingStatus: string;
  /** Ids sharing the correlation id, in time order. */
  relatedEventIds: string[];
}
