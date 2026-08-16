import {
  EMERGING_RISKS,
  EVENT_VOLUME_BUCKETS,
  HIGH_PRIORITY_RECOMMENDATION_COUNT,
  OPERATIONAL_HEALTH,
  OVERVIEW_KPIS,
} from "@/mocks/overview";
import type { EmergingRisk, OperationalHealth } from "@/types/overview";
import type { EventBucket } from "@/types/event";
import type { Metric } from "@/types/common";
import { http, resolve } from "./client";
import type { WireMetric } from "./wire";

/**
 * The API's health model reports what it could not measure, by id, instead of
 * folding those processes into an average. The console's `OperationalHealth` has
 * no field for that yet, so the list is surfaced through `statusLabel` — the one
 * place an operator will read it — rather than dropped.
 */
interface WireHealth {
  score: number | null;
  previousScore: number | null;
  status: "normal" | "warning" | "critical" | "unknown";
  series: OperationalHealth["series"];
  contributions: Array<{ key: string; label: string; score: number; weight: number }>;
  unmeasurableProcessIds: string[];
}

const STATUS_LABEL: Record<WireHealth["status"], string> = {
  normal: "Healthy",
  warning: "Healthy with risks",
  critical: "Degraded",
  unknown: "Not measurable",
};

function toMetric(wire: WireMetric): Metric {
  return {
    key: wire.key,
    label: wire.label,
    value: wire.value,
    unit: wire.unit as Metric["unit"],
    polarity: wire.polarity,
    delta: wire.delta,
    series: wire.series,
    description: wire.description,
  };
}

function toOperationalHealth(wire: WireHealth): OperationalHealth {
  const unmeasurable = wire.unmeasurableProcessIds.length;

  return {
    score: wire.score,
    previousScore: wire.previousScore,
    status:
      wire.status === "normal"
        ? "healthy"
        : wire.status === "warning"
          ? "healthy-with-risks"
          : wire.status === "critical"
            ? "degraded"
            : "critical",
    statusLabel:
      unmeasurable > 0
        ? `${STATUS_LABEL[wire.status]} · ${unmeasurable} process${unmeasurable === 1 ? "" : "es"} unmeasurable`
        : STATUS_LABEL[wire.status],
    // Neither trailing mean is computed server-side yet, and the current score
    // is not a stand-in for one. Null renders as an em dash, which is what the
    // console knows.
    average7d: null,
    average30d: null,
    series: wire.series,
    contributions: wire.contributions.map((entry) => ({
      key: entry.key,
      label: entry.label,
      score: Math.round(entry.score * 100),
      weight: entry.weight,
      delta: 0,
    })),
  };
}

export function getOverviewKpis(): Promise<Metric[]> {
  return resolve(
    () => OVERVIEW_KPIS,
    async () => (await http<WireMetric[]>("/overview/kpis")).map(toMetric),
  );
}

export function getOperationalHealth(): Promise<OperationalHealth> {
  return resolve(
    () => OPERATIONAL_HEALTH,
    async () => toOperationalHealth(await http<WireHealth>("/overview/health")),
    { latencyFactor: 1.3 },
  );
}

export function listEmergingRisks(): Promise<EmergingRisk[]> {
  return resolve(
    () => EMERGING_RISKS,
    async () => {
      const wire = await http<Array<EmergingRisk & { processId: string | null; velocity: number | null }>>(
        "/overview/risks",
      );
      return wire.map((risk) => ({
        ...risk,
        processId: risk.processId ?? "",
        // Null means the condition has not been open long enough for a rate to
        // mean anything. Flat is the honest rendering of "no movement known".
        velocity: risk.velocity ?? 0,
      }));
    },
  );
}

export function getEventVolume() {
  return resolve(
    () => EVENT_VOLUME_BUCKETS,
    () => http<EventBucket[]>("/overview/volume?buckets=24"),
  );
}

export const HIGH_PRIORITY_RECOMMENDATIONS = HIGH_PRIORITY_RECOMMENDATION_COUNT;
