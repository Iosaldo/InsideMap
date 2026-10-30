import type { ActorType, AiChangeChain, AiChangeRecord, AiImpactSnapshot } from "@/types/ai-change";
import { http, queryString } from "./client";

export function listAiChanges(query: {
  processId?: string;
  repository?: string;
  actorType?: ActorType;
  from?: number;
  to?: number;
} = {}): Promise<AiChangeRecord[]> {
  return http<AiChangeRecord[]>(`/ai/changes${queryString(query)}`);
}

export function getAiChangeChain(id: string): Promise<AiChangeChain> {
  return http<AiChangeChain>(`/ai/changes/${encodeURIComponent(id)}/chain`);
}

export function getAiImpact(query: {
  processId?: string;
  from?: number;
  to?: number;
  reworkWindowDays?: number;
} = {}): Promise<AiImpactSnapshot> {
  return http<AiImpactSnapshot>(`/ai/impact${queryString(query)}`);
}
