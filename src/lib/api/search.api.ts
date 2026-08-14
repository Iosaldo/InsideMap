import { EVENTS } from "@/mocks/events";
import { INTEGRATIONS, TEAM_MEMBERS } from "@/mocks/organization";
import { PROCESSES } from "@/mocks/processes";
import { RECOMMENDATIONS } from "@/mocks/recommendations";
import { SIGNALS } from "@/mocks/signals";
import { SIMULATIONS } from "@/mocks/simulations";
import { matchesSearch } from "@/lib/utils";
import type { HealthStatus, Severity } from "@/types/common";
import { request } from "./client";

export type SearchGroup =
  | "processes"
  | "signals"
  | "recommendations"
  | "events"
  | "simulations"
  | "integrations"
  | "members";

export interface SearchResult {
  id: string;
  group: SearchGroup;
  title: string;
  subtitle: string;
  href: string;
  status?: HealthStatus;
  severity?: Severity;
}

export const SEARCH_GROUP_LABEL: Record<SearchGroup, string> = {
  processes: "Processes",
  signals: "Signals",
  recommendations: "Recommendations",
  events: "Events",
  simulations: "Simulations",
  integrations: "Integrations",
  members: "People",
};

/**
 * Federated search across every entity type, capped per group.
 *
 * Caps matter: an operator typing "payment" should see the two processes and the
 * three signals, not eighty matching events pushing everything else off-screen.
 */
export function search(query: string): Promise<SearchResult[]> {
  return request(
    () => {
      if (!query.trim()) return [];
      const results: SearchResult[] = [];

      for (const process of PROCESSES) {
        if (!matchesSearch(query, process.name, process.domain, process.owner)) continue;
        results.push({
          id: process.id,
          group: "processes",
          title: process.name,
          subtitle: `${process.domain} · health ${process.healthScore} · ${process.ownerTeam}`,
          href: `/processes/${process.id}`,
          status: process.status,
        });
        if (results.filter((r) => r.group === "processes").length >= 5) break;
      }

      for (const signal of SIGNALS) {
        if (!matchesSearch(query, signal.title, signal.processName, signal.detector)) continue;
        results.push({
          id: signal.id,
          group: "signals",
          title: signal.title,
          subtitle: `${signal.processName} · confidence ${Math.round(signal.confidence * 100)}%`,
          href: `/signals/${signal.id}`,
          severity: signal.severity,
        });
        if (results.filter((r) => r.group === "signals").length >= 5) break;
      }

      for (const rec of RECOMMENDATIONS) {
        if (!matchesSearch(query, rec.title, rec.processName, rec.category)) continue;
        results.push({
          id: rec.id,
          group: "recommendations",
          title: rec.title,
          subtitle: `${rec.processName} · ${rec.impact} impact · ${rec.effort} effort`,
          href: `/recommendations/${rec.id}`,
        });
        if (results.filter((r) => r.group === "recommendations").length >= 5) break;
      }

      for (const event of EVENTS) {
        if (!matchesSearch(query, event.type, event.correlationId, event.id, event.message)) continue;
        results.push({
          id: event.id,
          group: "events",
          title: event.type,
          subtitle: `${event.processName} · ${event.source} · ${event.correlationId}`,
          href: `/events?event=${event.id}`,
        });
        if (results.filter((r) => r.group === "events").length >= 4) break;
      }

      for (const simulation of SIMULATIONS) {
        if (!matchesSearch(query, simulation.name, simulation.processName)) continue;
        results.push({
          id: simulation.id,
          group: "simulations",
          title: simulation.name,
          subtitle: `${simulation.processName} · ${simulation.verdictLevel}`,
          href: `/simulations/${simulation.id}`,
        });
        if (results.filter((r) => r.group === "simulations").length >= 3) break;
      }

      for (const integration of INTEGRATIONS) {
        if (!matchesSearch(query, integration.name, integration.vendor)) continue;
        results.push({
          id: integration.id,
          group: "integrations",
          title: integration.name,
          subtitle: `${integration.vendor} · ${integration.state}`,
          href: `/integrations?integration=${integration.id}`,
          status: integration.health,
        });
        if (results.filter((r) => r.group === "integrations").length >= 3) break;
      }

      for (const member of TEAM_MEMBERS) {
        if (!matchesSearch(query, member.name, member.email, member.team)) continue;
        results.push({
          id: member.id,
          group: "members",
          title: member.name,
          subtitle: `${member.email} · ${member.role}`,
          href: `/team?member=${member.id}`,
        });
        if (results.filter((r) => r.group === "members").length >= 3) break;
      }

      return results;
    },
    { latencyFactor: 0.4 },
  );
}
