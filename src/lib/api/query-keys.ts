import type { EventQuery } from "./events.api";
import type { IntegrationQuery } from "./integrations.api";
import type { AuditQuery, MemberQuery } from "./organization.api";
import type { ProcessListParams } from "./processes.api";
import type { RecommendationQuery } from "./recommendations.api";
import type { SignalQuery } from "./signals.api";

/**
 * Every cache key in one place.
 *
 * Keys are hierarchical so an invalidation can target a whole domain
 * (`queryKeys.signals.all`) or one entity (`queryKeys.signals.detail(id)`)
 * without any component needing to know the key layout.
 */
export const queryKeys = {
  overview: {
    all: ["overview"] as const,
    kpis: () => [...queryKeys.overview.all, "kpis"] as const,
    health: () => [...queryKeys.overview.all, "health"] as const,
    risks: () => [...queryKeys.overview.all, "risks"] as const,
    volume: () => [...queryKeys.overview.all, "volume"] as const,
    dashboard: () => [...queryKeys.overview.all, "dashboard"] as const,
  },
  processes: {
    all: ["processes"] as const,
    list: (params?: ProcessListParams) => [...queryKeys.processes.all, "list", params ?? {}] as const,
    detail: (id: string) => [...queryKeys.processes.all, "detail", id] as const,
    graph: (id: string) => [...queryKeys.processes.all, "graph", id] as const,
    domains: () => [...queryKeys.processes.all, "domains"] as const,
    options: () => [...queryKeys.processes.all, "options"] as const,
  },
  ai: {
    all: ["ai"] as const,
    changes: (query?: { processId?: string; from?: number; to?: number }) =>
      [...queryKeys.ai.all, "changes", query ?? {}] as const,
    chain: (id: string) => [...queryKeys.ai.all, "chain", id] as const,
    impact: (query?: { processId?: string; from?: number; to?: number; reworkWindowDays?: number }) =>
      [...queryKeys.ai.all, "impact", query ?? {}] as const,
  },
  events: {
    all: ["events"] as const,
    list: (query?: EventQuery) => [...queryKeys.events.all, "list", query ?? {}] as const,
    detail: (id: string) => [...queryKeys.events.all, "detail", id] as const,
    related: (id: string) => [...queryKeys.events.all, "related", id] as const,
    histogram: (query?: EventQuery) => [...queryKeys.events.all, "histogram", query ?? {}] as const,
    facets: () => [...queryKeys.events.all, "facets"] as const,
  },
  signals: {
    all: ["signals"] as const,
    list: (query?: SignalQuery) => [...queryKeys.signals.all, "list", query ?? {}] as const,
    detail: (id: string) => [...queryKeys.signals.all, "detail", id] as const,
    events: (id: string) => [...queryKeys.signals.all, "events", id] as const,
  },
  recommendations: {
    all: ["recommendations"] as const,
    list: (query?: RecommendationQuery) =>
      [...queryKeys.recommendations.all, "list", query ?? {}] as const,
    detail: (id: string) => [...queryKeys.recommendations.all, "detail", id] as const,
    evidence: (id: string) => [...queryKeys.recommendations.all, "evidence", id] as const,
  },
  simulations: {
    all: ["simulations"] as const,
    list: () => [...queryKeys.simulations.all, "list"] as const,
    detail: (id: string) => [...queryKeys.simulations.all, "detail", id] as const,
    levers: () => [...queryKeys.simulations.all, "levers"] as const,
  },
  integrations: {
    all: ["integrations"] as const,
    list: (query?: IntegrationQuery) => [...queryKeys.integrations.all, "list", query ?? {}] as const,
    detail: (id: string) => [...queryKeys.integrations.all, "detail", id] as const,
    catalogue: () => [...queryKeys.integrations.all, "catalogue"] as const,
  },
  organization: {
    all: ["organization"] as const,
    currentUser: () => [...queryKeys.organization.all, "current-user"] as const,
    list: () => [...queryKeys.organization.all, "list"] as const,
    members: (query?: MemberQuery) => [...queryKeys.organization.all, "members", query ?? {}] as const,
    permissions: () => [...queryKeys.organization.all, "permissions"] as const,
    audit: (query?: AuditQuery) => [...queryKeys.organization.all, "audit", query ?? {}] as const,
    notifications: () => [...queryKeys.organization.all, "notifications"] as const,
    apiKeys: () => [...queryKeys.organization.all, "api-keys"] as const,
    webhooks: () => [...queryKeys.organization.all, "webhooks"] as const,
    settings: () => [...queryKeys.organization.all, "settings"] as const,
    billing: () => [...queryKeys.organization.all, "billing"] as const,
  },
  search: (query: string) => ["search", query] as const,
} as const;
