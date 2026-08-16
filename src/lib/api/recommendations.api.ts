import { RECOMMENDATIONS, RECOMMENDATION_BY_ID } from "@/mocks/recommendations";
import { SIGNAL_BY_ID } from "@/mocks/signals";
import { REFERENCE_NOW } from "@/lib/constants";
import { matchesSearch } from "@/lib/utils";
import type { Signal } from "@/types/signal";
import type {
  DecisionRecord,
  Recommendation,
  RecommendationFilters,
} from "@/types/recommendation";
import { notFound, notImplemented, request, API_MODE } from "./client";

/**
 * Recommendations have no endpoint: the domain model and the human approval
 * workflow are not built, and `recordDecision` additionally needs a real actor
 * identity for its audit record.
 */
function gap(): never {
  return notImplemented(
    "Recommendations",
    "The recommendations domain and its approval workflow are not implemented server-side.",
  );
}

export interface RecommendationQuery extends RecommendationFilters {
  limit?: number;
}

const IMPACT_RANK = { high: 3, medium: 2, low: 1 } as const;

function applyFilters(items: Recommendation[], query: RecommendationQuery) {
  return items.filter((rec) => {
    if (query.statuses?.length && !query.statuses.includes(rec.status)) return false;
    if (query.impacts?.length && !query.impacts.includes(rec.impact)) return false;
    if (query.efforts?.length && !query.efforts.includes(rec.effort)) return false;
    if (query.processIds?.length && !query.processIds.includes(rec.processId)) return false;
    return matchesSearch(query.search, rec.title, rec.problem, rec.processName, rec.category);
  });
}

export function listRecommendations(query: RecommendationQuery = {}) {
  if (API_MODE === "http") gap();
  return request(() => {
    const filtered = applyFilters(RECOMMENDATIONS, query);
    /**
     * Ranked by expected value rather than raw impact: a high-impact change that
     * nobody can afford to build is worth less than a medium-impact one that
     * ships this week.
     */
    const sorted = [...filtered].sort((a, b) => {
      const scoreA = IMPACT_RANK[a.impact] * a.confidence;
      const scoreB = IMPACT_RANK[b.impact] * b.confidence;
      return scoreB - scoreA || b.createdAt - a.createdAt;
    });
    return query.limit ? sorted.slice(0, query.limit) : sorted;
  });
}

export function getRecommendation(id: string): Promise<Recommendation> {
  if (API_MODE === "http") gap();
  return request(() => {
    const rec = RECOMMENDATION_BY_ID.get(id);
    if (!rec) notFound("recommendation");
    return rec;
  });
}

export function listRecommendationEvidence(id: string): Promise<Signal[]> {
  if (API_MODE === "http") gap();
  return request(() => {
    const rec = RECOMMENDATION_BY_ID.get(id);
    if (!rec) notFound("recommendation");
    return rec.evidenceSignalIds
      .map((signalId) => SIGNAL_BY_ID.get(signalId))
      .filter((signal): signal is Signal => Boolean(signal));
  });
}

export interface DecisionInput {
  id: string;
  action: DecisionRecord["action"];
  note?: string;
  actor: string;
}

export function recordDecision({ id, action, note, actor }: DecisionInput): Promise<Recommendation> {
  if (API_MODE === "http") gap();
  return request(
    () => {
      const rec = RECOMMENDATION_BY_ID.get(id);
      if (!rec) notFound("recommendation");

      const decision: DecisionRecord = { at: REFERENCE_NOW, by: actor, action, note };
      const status: Recommendation["status"] =
        action === "approved" ? "approved" : action === "rejected" ? "rejected" : "under-review";

      const updated: Recommendation = {
        ...rec,
        status,
        decisions: [...rec.decisions, decision],
      };

      RECOMMENDATION_BY_ID.set(id, updated);
      const index = RECOMMENDATIONS.findIndex((r) => r.id === id);
      if (index >= 0) RECOMMENDATIONS[index] = updated;
      return updated;
    },
    { latencyFactor: 2 },
  );
}
