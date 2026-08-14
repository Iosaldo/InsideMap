import type { Metric, Money, Severity, TimeSeriesPoint } from "./common";

export interface OperationalHealth {
  score: number;
  previousScore: number;
  status: "healthy" | "healthy-with-risks" | "degraded" | "critical";
  statusLabel: string;
  average7d: number;
  average30d: number;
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
