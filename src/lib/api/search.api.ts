import type { HealthStatus, Severity } from "@/types/common";
import { listEvents } from "./events.api";
import { listIntegrations } from "./integrations.api";
import { listProcesses } from "./processes.api";
import { listRecommendations } from "./recommendations.api";
import { listSignals } from "./signals.api";
import { listSimulations } from "./simulations.api";

/**
 * Federated search for the command palette.
 *
 * Six domains, queried in parallel against the API. Two properties are worth
 * being explicit about:
 *
 * **It searches the server, not the screen.** Every request carries the term to
 * an endpoint that filters it, so typing "checkout" finds the process whether or
 * not the processes page has ever been opened in this session. A palette that
 * filtered whatever happened to be in the query cache would silently return
 * less to somebody who had just signed in.
 *
 * **A domain that fails is omitted, not fatal.** The palette is a navigation
 * aid; if recommendations are unavailable, the processes and signals results
 * are still worth showing. `allSettled` is what makes one failing domain cost
 * only its own group.
 *
 * Caps are per group. An operator typing "payment" should see the two processes
 * and the three signals, not eighty matching events pushing everything else
 * off-screen.
 */

export type SearchGroup =
  | "processes"
  | "signals"
  | "recommendations"
  | "events"
  | "simulations"
  | "integrations";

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
  simulations: "Simulations",
  events: "Events",
  integrations: "Integrations",
};

/**
 * The order groups appear in.
 *
 * Not alphabetical and not by result count: it follows the product's own
 * hierarchy — what is happening (processes, signals), what to do about it
 * (recommendations, simulations), and the raw material underneath (events,
 * integrations).
 */
const GROUP_ORDER: SearchGroup[] = [
  "processes",
  "signals",
  "recommendations",
  "simulations",
  "events",
  "integrations",
];

/** Per group, so no single domain can crowd out the rest. */
const CAP = 4;

export async function search(query: string): Promise<SearchResult[]> {
  const term = query.trim();
  if (term === "") return [];

  const [processes, signals, recommendations, simulations, events, integrations] =
    await Promise.allSettled([
      listProcesses({ search: term }),
      listSignals({ search: term, limit: CAP }),
      listRecommendations({ search: term, limit: CAP }),
      listSimulations(),
      listEvents({ search: term, pageSize: CAP }),
      listIntegrations(),
    ]);

  const results: SearchResult[] = [];

  if (processes.status === "fulfilled") {
    for (const process of processes.value.slice(0, CAP)) {
      results.push({
        id: process.id,
        group: "processes",
        title: process.name,
        subtitle: `${process.domain} · ${process.activeSignals} active signals`,
        href: `/processes/${process.id}`,
        status: process.status,
      });
    }
  }

  if (signals.status === "fulfilled") {
    for (const signal of signals.value.slice(0, CAP)) {
      results.push({
        id: signal.id,
        group: "signals",
        title: signal.title,
        subtitle: `${signal.processName} · confidence ${Math.round(signal.confidence * 100)}%`,
        href: `/signals/${signal.id}`,
        severity: signal.severity,
      });
    }
  }

  if (recommendations.status === "fulfilled") {
    for (const recommendation of recommendations.value.slice(0, CAP)) {
      results.push({
        id: recommendation.id,
        group: "recommendations",
        title: recommendation.title,
        subtitle: `${recommendation.processName} · ${recommendation.status}`,
        href: `/recommendations/${recommendation.id}`,
      });
    }
  }

  if (simulations.status === "fulfilled") {
    // Simulations have no server-side search filter, so the term is applied
    // here — over a page the server already bounded, not over the whole table.
    const matching = simulations.value.filter((simulation) =>
      matches(term, simulation.name, simulation.processName),
    );

    for (const simulation of matching.slice(0, CAP)) {
      results.push({
        id: simulation.id,
        group: "simulations",
        title: simulation.name,
        subtitle: `${simulation.processName} · ${simulation.status}`,
        href: `/simulations/${simulation.id}`,
      });
    }
  }

  if (events.status === "fulfilled") {
    for (const event of events.value.data.items.slice(0, CAP)) {
      results.push({
        id: event.id,
        group: "events",
        title: event.type,
        subtitle: [event.processName, event.source, event.correlationId]
          .filter(Boolean)
          .join(" · "),
        href: `/events?event=${event.id}`,
      });
    }
  }

  if (integrations.status === "fulfilled") {
    // Same as simulations: no server-side term filter on this endpoint.
    const matching = integrations.value.filter((integration) =>
      matches(term, integration.name, integration.vendor),
    );

    for (const integration of matching.slice(0, CAP)) {
      results.push({
        id: integration.id,
        group: "integrations",
        title: integration.name,
        subtitle: `${integration.vendor} · ${integration.state}`,
        href: `/integrations?integration=${integration.id}`,
        status: integration.health,
      });
    }
  }

  return results.sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group));
}

/** Case-insensitive substring across any of the given fields. */
function matches(term: string, ...fields: Array<string | null | undefined>): boolean {
  const needle = term.toLowerCase();
  return fields.some((field) => field?.toLowerCase().includes(needle) ?? false);
}
