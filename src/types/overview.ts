import type { Metric, Money, Severity, TimeSeriesPoint } from "./common";

export interface OperationalHealth {
  /** Null when nothing in the estate could be measured in the window. */
  score: number | null;
  /** Null when the preceding window held nothing to compare against. */
  previousScore: number | null;
  status: "healthy" | "healthy-with-risks" | "degraded" | "critical";
  statusLabel: string;
  /** Null until the trailing means are computed server-side. */
  average7d: number | null;
  average30d: number | null;
  series: TimeSeriesPoint[];
  /** Per-dimension breakdown of how the composite score was reached. */
  contributions: Array<{
    key: string;
    label: string;
    score: number;
    weight: number;
    delta: number;
  }>;
}

export interface EmergingRisk {
  id: string;
  severity: Severity;
  processId: string;
  processName: string;
  headline: string;
  detail: string;
  confidence: number;
  detectedAt: number;
  potentialImpact: Money;
  signalId: string;
  /** How fast the underlying indicator is moving, as a fraction per hour. */
  velocity: number;
}

export interface OverviewSnapshot {
  kpis: Metric[];
  health: OperationalHealth;
  risks: EmergingRisk[];
}
