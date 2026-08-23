import type { Metric, Money, Severity, TimeSeriesPoint, UnknownReason } from "./common";

export interface OperationalHealth {
  /**
   * Null when there is not enough observed data to compute a score.
   *
   * Never 0 to mean "we don't know" — a zero here reads as "catastrophically
   * unhealthy", which is a different and equally wrong claim. Absence of
   * evidence is reported as absence, not as a number.
   */
  score: number | null;
  /** Null until a history of scores exists to compare against. */
  previousScore: number | null;
  average7d: number | null;
  average30d: number | null;
  status: "healthy" | "healthy-with-risks" | "degraded" | "critical" | "unknown";
  statusLabel: string;
  /** Present only when `status` is "unknown". */
  unknownReason?: UnknownReason;
  /** Only points actually measured; empty while nothing has been observed. */
  series: TimeSeriesPoint[];
  /** Per-dimension breakdown of how the composite score was reached. */
  contributions: Array<{
    key: string;
    label: string;
    score: number;
    weight: number;
    delta: number;
  }>;
  /** What the score covers, so the console can state its basis rather than imply totality. */
  observedWindow: { from: number; to: number; eventCount: number };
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
