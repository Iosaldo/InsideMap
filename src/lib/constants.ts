import type {
  HealthStatus,
  Severity,
  TimeRange,
  TimeRangeKey,
} from "@/types/common";
import type { SignalCategory } from "@/types/signal";

/**
 * The clock the server renders with, before the browser's takes over.
 *
 * Every timestamp in the console is relative, and the server cannot know the
 * browser's time — so both render this constant and `AppStateProvider` swaps in
 * the real one on mount. The value itself is arbitrary and never reaches the
 * screen: data arrives from the client-side query cache, which is after the
 * swap. What matters is only that the server and the client's first paint agree.
 *
 * It is not a data anchor. It was one, for the mock dataset that used to be
 * generated around it; that dataset is gone, and reading it as "now" is what
 * left every live surface querying a window fifteen days in the past.
 */
export const REFERENCE_NOW = Date.UTC(2026, 7, 14, 14, 45, 0);

export const TIME_RANGES: Record<TimeRangeKey, TimeRange> = {
  "1h": { key: "1h", label: "Last hour", durationMs: 3_600_000 },
  "6h": { key: "6h", label: "Last 6 hours", durationMs: 21_600_000 },
  "24h": { key: "24h", label: "Last 24 hours", durationMs: 86_400_000 },
  "7d": { key: "7d", label: "Last 7 days", durationMs: 604_800_000 },
  "30d": { key: "30d", label: "Last 30 days", durationMs: 2_592_000_000 },
  "90d": { key: "90d", label: "Last 90 days", durationMs: 7_776_000_000 },
};

export const TIME_RANGE_ORDER: TimeRangeKey[] = ["1h", "6h", "24h", "7d", "30d", "90d"];

export const STATUS_LABEL: Record<HealthStatus, string> = {
  normal: "Normal",
  warning: "Warning",
  critical: "Critical",
  unknown: "Unknown",
};

/**
 * Status colour is centralised so that "warning" is the same amber in a badge, a
 * graph node, a chart series and a table cell. Divergence here is the fastest
 * way to make an operations product feel untrustworthy.
 */
export const STATUS_STYLE: Record<
  HealthStatus,
  { text: string; bg: string; border: string; dot: string; chart: string }
> = {
  normal: {
    text: "text-ok",
    bg: "bg-ok-bg",
    border: "border-ok-border",
    dot: "bg-ok",
    chart: "var(--status-ok)",
  },
  warning: {
    text: "text-warn",
    bg: "bg-warn-bg",
    border: "border-warn-border",
    dot: "bg-warn",
    chart: "var(--status-warn)",
  },
  critical: {
    text: "text-critical",
    bg: "bg-critical-bg",
    border: "border-critical-border",
    dot: "bg-critical",
    chart: "var(--status-critical)",
  },
  unknown: {
    text: "text-unknown",
    bg: "bg-unknown-bg",
    border: "border-unknown-border",
    dot: "bg-unknown",
    chart: "var(--status-unknown)",
  },
};

export const SEVERITY_LABEL: Record<Severity, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  critical: "Critical",
};

export const SEVERITY_RANK: Record<Severity, number> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
};

export const SEVERITY_TO_STATUS: Record<Severity, HealthStatus> = {
  low: "normal",
  medium: "warning",
  high: "warning",
  critical: "critical",
};

export const SIGNAL_CATEGORY_LABEL: Record<SignalCategory, string> = {
  anomaly: "Anomaly",
  latency: "Latency",
  "failure-risk": "Failure Risk",
  capacity: "Capacity",
  dependency: "Dependency",
  sla: "SLA",
  "behavior-change": "Behavior Change",
};

export const SIGNAL_CATEGORY_ORDER: SignalCategory[] = [
  "anomaly",
  "latency",
  "failure-risk",
  "capacity",
  "dependency",
  "sla",
  "behavior-change",
];

/** Thresholds that turn a raw health score into a status. */
export const HEALTH_THRESHOLDS = { critical: 60, warning: 80 } as const;

/**
 * A score with no value is "unknown", never "critical".
 *
 * Falling through to a numeric band would put every unmeasured process in the
 * red — which reads as "these are failing" rather than "these are not being
 * watched", and sends an operator to fix the wrong thing.
 */
export function healthToStatus(score: number | null | undefined): HealthStatus {
  if (score === null || score === undefined || !Number.isFinite(score)) return "unknown";
  if (score < HEALTH_THRESHOLDS.critical) return "critical";
  if (score < HEALTH_THRESHOLDS.warning) return "warning";
  return "normal";
}

/**
 * Confidence bands. The product never renders a bare percentage without a band,
 * because "87%" means nothing to an operator deciding whether to act on it.
 */
export const CONFIDENCE_BANDS = [
  { min: 0.9, label: "Very high", tone: "ok" as const },
  { min: 0.75, label: "High", tone: "ok" as const },
  { min: 0.6, label: "Moderate", tone: "warn" as const },
  { min: 0, label: "Low", tone: "unknown" as const },
];

export function confidenceBand(confidence: number) {
  return CONFIDENCE_BANDS.find((band) => confidence >= band.min) ?? CONFIDENCE_BANDS.at(-1)!;
}

export const DEFAULT_CURRENCY = "EUR" as const;

export const PAGE_SIZE = 25;

/**
 * Regions the console names. The API accepts any `eu-west-1`-shaped code rather
 * than this list, so a stored value that is missing here is still shown — it is
 * not rewritten to the first item.
 */
export const DATA_REGIONS: Array<{ value: string; label: string }> = [
  { value: "eu-west-1", label: "EU West · Ireland" },
  { value: "eu-west-2", label: "EU West · London" },
  { value: "eu-west-3", label: "EU West · Paris" },
  { value: "eu-central-1", label: "EU Central · Frankfurt" },
  { value: "eu-north-1", label: "EU North · Stockholm" },
  { value: "us-east-1", label: "US East · N. Virginia" },
  { value: "us-east-2", label: "US East · Ohio" },
  { value: "us-west-1", label: "US West · N. California" },
  { value: "us-west-2", label: "US West · Oregon" },
  { value: "ca-central-1", label: "Canada · Montreal" },
  { value: "sa-east-1", label: "South America · São Paulo" },
  { value: "ap-south-1", label: "Asia Pacific · Mumbai" },
  { value: "ap-southeast-1", label: "Asia Pacific · Singapore" },
  { value: "ap-southeast-2", label: "Asia Pacific · Sydney" },
  { value: "ap-northeast-1", label: "Asia Pacific · Tokyo" },
  { value: "me-south-1", label: "Middle East · Bahrain" },
  { value: "af-south-1", label: "Africa · Cape Town" },
];
