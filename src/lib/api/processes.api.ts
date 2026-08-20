import type { HealthStatus } from "@/types/common";
import type { ProcessDetail, ProcessGraph, ProcessSummary } from "@/types/process";
import { http, queryString } from "./client";

export interface ProcessListParams {
  search?: string;
  statuses?: HealthStatus[];
  domains?: string[];
  sort?: { key: keyof ProcessSummary; direction: "asc" | "desc" };
}

export function listProcesses(params: ProcessListParams = {}) {
  return http<ProcessSummary[]>(`/processes${queryString(params as Record<string, unknown>)}`);
}

export function getProcess(id: string): Promise<ProcessDetail> {
  return http<ProcessDetail>(`/processes/${encodeURIComponent(id)}`);
}

export function getProcessGraph(id: string): Promise<ProcessGraph> {
  return http<ProcessGraph>(`/processes/${encodeURIComponent(id)}/graph`);
}

export function listProcessDomains() {
  return http<string[]>("/processes/domains");
}

/** Lightweight option list for filters and pickers; avoids shipping full summaries. */
export function listProcessOptions() {
  return http<Array<{ id: string; name: string; status: HealthStatus }>>("/processes/options");
}
