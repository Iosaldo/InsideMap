import { PROCESS_DETAILS, PROCESS_GRAPHS, PROCESSES } from "@/mocks/processes";
import { RECOMMENDATIONS } from "@/mocks/recommendations";
import { SIGNALS } from "@/mocks/signals";
import { matchesSearch, sortBy } from "@/lib/utils";
import type { HealthStatus } from "@/types/common";
import type { ProcessDetail, ProcessGraph, ProcessSummary } from "@/types/process";

import { ApiError, http, notFound, resolve, toQuery } from "./client";

/**
 * The API's process detail.
 *
 * It carries everything the console's `ProcessDetail` needs except the two
 * shapes that require the correlation engine — `dependencies` and `stages` — and
 * adds `healthContributions`, the decomposition behind the score.
 */
interface WireProcessDetail extends ProcessSummary {
  description: string;
  businessImpact: number;
  latencySeries: ProcessDetail["latencySeries"];
  throughputSeries: ProcessDetail["throughputSeries"];
  errorSeries: ProcessDetail["errorSeries"];
  healthContributions: Array<{ key: string; label: string; score: number; weight: number }>;
  sources: string[];
}

function toProcessDetail(wire: WireProcessDetail): ProcessDetail {
  return {
    ...wire,
    openRecommendations: null,
    /**
     * Empty, not invented. Dependencies, per-stage contribution and the SLA
     * series are what the correlation engine produces, and it does not exist
     * yet. The console renders empty states for each, which says "not measured
     * here" — a fabricated topology would say something false about the system.
     */
    dependencies: [],
    stages: [],
    metrics: [],
    slaSeries: [],
  };
}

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
  return resolve(
    () => {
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
          // Within a status band, the lower score needs attention first. An
          // unmeasurable process has no score to compare, and its status has
          // already placed it.
          (a, b) => rank[a.status] - rank[b.status] || (a.healthScore ?? 0) - (b.healthScore ?? 0),
        );
      }

      return items;
    },
    () =>
      http<ProcessSummary[]>(
        `/processes${toQuery({
          search: params.search,
          statuses: params.statuses,
          domains: params.domains,
          sort: params.sort?.key,
          direction: params.sort?.direction,
        })}`,
      ),
  );
}

export function getProcess(id: string): Promise<ProcessDetail> {
  return resolve(
    () => {
      const detail = PROCESS_DETAILS[id];
      if (!detail) notFound("process");
      return { ...detail, ...withCounts(detail) };
    },
    async () => {
      const wire = await http<WireProcessDetail>(`/processes/${encodeURIComponent(id)}`);
      return toProcessDetail(wire);
    },
  );
}

/**
 * Process topology.
 *
 * There is no endpoint for this: nodes, edges and per-step contribution are what
 * the correlation engine produces, and it is not built. Against a real backend
 * this fails rather than falling back to the sample topology — a fabricated
 * graph rendered beside measured latency and error rates would be read as
 * measured too, which is the one mistake this product is built to refuse.
 */
export function getProcessGraph(id: string): Promise<ProcessGraph> {
  return resolve(
    () => {
      const graph = PROCESS_GRAPHS[id];
      if (!graph) notFound("process graph");
      return graph;
    },
    () =>
      Promise.reject(
        new ApiError(
          "Process topology is not available",
          501,
          "not_implemented",
          "Topology comes from the correlation engine, which this deployment does not run yet. Every other measurement on this process is live.",
        ),
      ),
    { latencyFactor: 1.4 },
  );
}

export function listProcessDomains() {
  return resolve(
    () => Array.from(new Set(PROCESSES.map((p) => p.domain))).sort(),
    () => http<string[]>("/processes/domains"),
  );
}

/** Lightweight option list for filters and pickers; avoids shipping full summaries. */
export function listProcessOptions() {
  return resolve(
    () => PROCESSES.map((p) => ({ id: p.id, name: p.name, status: p.status })),
    () => http<Array<{ id: string; name: string; status: HealthStatus }>>("/processes/options"),
  );
}
