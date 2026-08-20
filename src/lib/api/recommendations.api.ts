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
  actor: string;
}

export function recordDecision({ id, action, note, actor }: DecisionInput): Promise<Recommendation> {
  return http<Recommendation>(`/recommendations/${encodeURIComponent(id)}/decision`, {
    method: "POST",
    body: JSON.stringify({ action, note, actor }),
  });
}
