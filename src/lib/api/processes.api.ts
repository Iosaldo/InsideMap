import { PROCESS_DETAILS, PROCESS_GRAPHS, PROCESSES } from "@/mocks/processes";
import { RECOMMENDATIONS } from "@/mocks/recommendations";
import { SIGNALS } from "@/mocks/signals";
import { matchesSearch, sortBy } from "@/lib/utils";
import type { HealthStatus } from "@/types/common";
import type { ProcessDetail, ProcessGraph, ProcessSummary } from "@/types/process";
import { notFound, request } from "./client";

export interface ProcessListParams {
  search?: string;
  statuses?: HealthStatus[];
  domains?: string[];
  sort?: { key: keyof ProcessSummary; direction: "asc" | "desc" };
}

/** Counts are joined here rather than baked into the mock so they never drift. */
function withCounts(process: ProcessSummary): ProcessSummary {
  return {
    ...process,
    activeSignals: SIGNALS.filter((s) => s.processId === process.id && s.state === "active").length,
    openRecommendations: RECOMMENDATIONS.filter(
      (r) => r.processId === process.id && (r.status === "proposed" || r.status === "under-review"),
    ).length,
  };
}

export function listProcesses(params: ProcessListParams = {}) {
  return request(() => {
    let items = PROCESSES.map(withCounts);

    if (params.statuses?.length) {
      items = items.filter((p) => params.statuses!.includes(p.status));
    }
    if (params.domains?.length) {
      items = items.filter((p) => params.domains!.includes(p.domain));
    }
    if (params.search) {
      items = items.filter((p) =>
        matchesSearch(params.search, p.name, p.domain, p.owner, p.ownerTeam),
      );
    }

    if (params.sort) {
      items = sortBy(
        items,
        (p) => {
          const value = p[params.sort!.key];
          return typeof value === "number" || typeof value === "string" ? value : 0;
        },
        params.sort.direction,
      );
    } else {
      // Default ordering surfaces the processes that need attention first.
      const rank: Record<HealthStatus, number> = { critical: 0, warning: 1, unknown: 2, normal: 3 };
      items = [...items].sort(
        (a, b) => rank[a.status] - rank[b.status] || a.healthScore - b.healthScore,
      );
    }

    return items;
  });
}

export function getProcess(id: string): Promise<ProcessDetail> {
  return request(() => {
    const detail = PROCESS_DETAILS[id];
    if (!detail) notFound("process");
    return { ...detail, ...withCounts(detail) };
  });
}

export function getProcessGraph(id: string): Promise<ProcessGraph> {
  return request(
    () => {
      const graph = PROCESS_GRAPHS[id];
      if (!graph) notFound("process graph");
      return graph;
    },
    { latencyFactor: 1.4 },
  );
}

export function listProcessDomains() {
  return request(() => Array.from(new Set(PROCESSES.map((p) => p.domain))).sort());
}

/** Lightweight option list for filters and pickers; avoids shipping full summaries. */
export function listProcessOptions() {
  return request(() => PROCESSES.map((p) => ({ id: p.id, name: p.name, status: p.status })));
}
