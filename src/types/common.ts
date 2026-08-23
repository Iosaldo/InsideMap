/**
 * Vocabulary shared by every domain in InsideMap.
 *
 * The product makes a hard distinction between three kinds of statement:
 *   - `observed`  — something that happened and was recorded (an event, a metric)
 *   - `detected`  — something a detector flagged from observed data (a signal)
 *   - `projected` — something a model expects to happen (a simulation, a forecast)
 *
 * That distinction is carried in the type system so the UI can never silently
 * present a projection as if it were a fact.
 */
export type Assertion = "observed" | "detected" | "projected";

export type HealthStatus = "normal" | "warning" | "critical" | "unknown";

/**
 * Why the platform declines to report a measurement.
 *
 * Lives here because every domain needs it and they must all mean the same
 * thing by it. The two cases are never merged: a source that has never reported
 * is being set up, while one that reported and stopped has something broken
 * now, and an operator acts differently on each.
 *
 * A value of `null` alongside one of these is the shape the whole API uses to
 * say "unknown". Zero is never used for that — a real zero is a measurement.
 */
export type UnknownReason = "no_events_observed" | "collector_stopped_reporting";

export type Severity = "low" | "medium" | "high" | "critical";

export type Trend = "up" | "down" | "flat";

/** Direction in which "up" should be read. Latency up is bad, throughput up is good. */
export type TrendPolarity = "higher-is-better" | "lower-is-better" | "neutral";

export type Environment = "production" | "staging" | "development";

export type TimeRangeKey = "1h" | "6h" | "24h" | "7d" | "30d" | "90d";

export interface TimeRange {
  key: TimeRangeKey;
  label: string;
  /** Duration in milliseconds; used to derive the window from the reference clock. */
  durationMs: number;
}

export interface TimeSeriesPoint {
  /** Epoch milliseconds. */
  t: number;
  value: number;
}

/** A forecast series carries an uncertainty band; an observed series never does. */
export interface ProjectedSeriesPoint extends TimeSeriesPoint {
  lower: number;
  upper: number;
}

export interface Delta {
  /** Absolute change against the comparison window. */
  absolute: number;
  /** Fractional change, e.g. 0.084 for +8.4%. */
  percent: number;
  direction: Trend;
}

export interface Metric {
  key: string;
  label: string;
  value: number;
  unit: MetricUnit;
  delta?: Delta;
  polarity: TrendPolarity;
  /** Threshold beyond which the metric is considered degraded. */
  threshold?: number;
  series?: TimeSeriesPoint[];
  description?: string;
}

export type MetricUnit =
  | "count"
  | "ms"
  | "percent"
  | "ratio"
  | "currency"
  | "per-minute"
  | "score"
  | "bytes";

export interface Money {
  amount: number;
  currency: "EUR" | "USD" | "GBP";
}

export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
}

export interface Actor {
  id: string;
  name: string;
  email: string;
  initials: string;
  role: Role;
  avatarTone: number;
}

export type Role = "owner" | "admin" | "operator" | "analyst" | "viewer";

/**
 * Every list endpoint can come back incomplete — a collector may be lagging or a
 * region unreachable. The UI must be able to say so rather than quietly
 * under-reporting, so partiality travels with the payload.
 */
export interface DataEnvelope<T> {
  data: T;
  partial?: {
    reason: string;
    missingSources: string[];
    coverage: number;
  };
  generatedAt: number;
}
