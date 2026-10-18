import type { DashboardOverview, EmergingRisk, OperationalHealth } from "@/types/overview";
import type { Metric } from "@/types/common";
import type { EventBucket } from "@/types/event";
import { http } from "./client";

export function getDashboardOverview(): Promise<DashboardOverview> {
  return http<DashboardOverview>("/overview/dashboard");
}

export function getOverviewKpis(): Promise<Metric[]> {
  return http<Metric[]>("/overview/kpis");
}

export function getOperationalHealth(): Promise<OperationalHealth> {
  return http<OperationalHealth>("/overview/operational-health");
}

export function listEmergingRisks(): Promise<EmergingRisk[]> {
  return http<EmergingRisk[]>("/overview/emerging-risks");
}

export function getEventVolume() {
  return http<EventBucket[]>("/overview/event-volume");
}

export const HIGH_PRIORITY_RECOMMENDATIONS = 0;
