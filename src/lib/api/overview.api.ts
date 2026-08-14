import {
  EMERGING_RISKS,
  EVENT_VOLUME_BUCKETS,
  HIGH_PRIORITY_RECOMMENDATION_COUNT,
  OPERATIONAL_HEALTH,
  OVERVIEW_KPIS,
} from "@/mocks/overview";
import type { EmergingRisk, OperationalHealth } from "@/types/overview";
import type { Metric } from "@/types/common";
import { request } from "./client";

export function getOverviewKpis(): Promise<Metric[]> {
  return request(() => OVERVIEW_KPIS);
}

export function getOperationalHealth(): Promise<OperationalHealth> {
  return request(() => OPERATIONAL_HEALTH, { latencyFactor: 1.3 });
}

export function listEmergingRisks(): Promise<EmergingRisk[]> {
  return request(() => EMERGING_RISKS);
}

export function getEventVolume() {
  return request(() => EVENT_VOLUME_BUCKETS);
}

export const HIGH_PRIORITY_RECOMMENDATIONS = HIGH_PRIORITY_RECOMMENDATION_COUNT;
