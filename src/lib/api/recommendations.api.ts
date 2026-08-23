import type { Signal } from "@/types/signal";
import type {
  DecisionRecord,
  Recommendation,
  RecommendationFilters,
} from "@/types/recommendation";
import { http, queryString } from "./client";

export interface RecommendationQuery extends RecommendationFilters {
  limit?: number;
}

export function listRecommendations(query: RecommendationQuery = {}) {
  return http<Recommendation[]>(`/recommendations${queryString(query as Record<string, unknown>)}`);
}

export function getRecommendation(id: string): Promise<Recommendation> {
  return http<Recommendation>(`/recommendations/${encodeURIComponent(id)}`);
}

export function listRecommendationEvidence(id: string): Promise<Signal[]> {
  return http<Signal[]>(`/recommendations/${encodeURIComponent(id)}/evidence`);
}

export interface DecisionInput {
  id: string;
  action: DecisionRecord["action"];
  note?: string;
}

/**
 * Files a decision.
 *
 * Deliberately sends no actor. The API derives it from the session and refuses
 * to read one from the body — an audit trail whose author the caller can choose
 * is worse than none, because it is believed.
 */
export function recordDecision({ id, action, note }: DecisionInput): Promise<Recommendation> {
  return http<Recommendation>(`/recommendations/${encodeURIComponent(id)}/decision`, {
    method: "POST",
    body: JSON.stringify({ action, note }),
  });
}
