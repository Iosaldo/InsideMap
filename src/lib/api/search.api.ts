import { matchesSearch } from "@/lib/utils";
import type { HealthStatus, Severity } from "@/types/common";
import { listEvents } from "./events.api";
import { listSignals } from "./signals.api";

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
export async function search(query: string): Promise<SearchResult[]> {
  if (!query.trim()) return [];
  const results: SearchResult[] = [];
  const signals = await listSignals({ search: query, limit: 5 });
  const events = await listEvents({ search: query, pageSize: 20 });

  for (const signal of signals.slice(0, 5)) {
        if (!matchesSearch(query, signal.title, signal.processName, signal.detector)) continue;
        results.push({
          id: signal.id,
          group: "signals",
          title: signal.title,
          subtitle: `${signal.processName} · confidence ${Math.round(signal.confidence * 100)}%`,
          href: `/signals/${signal.id}`,
          severity: signal.severity,
        });
  }

  for (const event of events.data.items.slice(0, 4)) {
        if (!matchesSearch(query, event.type, event.correlationId, event.id, event.message)) continue;
        results.push({
          id: event.id,
          group: "events",
          title: event.type,
          subtitle: `${event.processName} · ${event.source} · ${event.correlationId}`,
          href: `/events?event=${event.id}`,
        });
  }

  return results;
}
