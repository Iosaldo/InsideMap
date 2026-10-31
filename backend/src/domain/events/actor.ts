/**
 * Who performed an operational event.
 *
 * `unknown` is a first-class value, not a missing measurement. Events ingested
 * before classification (schema v1) and events that carry no actor at all both
 * land here. They must never be folded into `human` — that would report a
 * coverage the platform does not have.
 */

export const ACTOR_TYPES = ["human", "ai_agent", "automation", "unknown"] as const;

export type ActorType = (typeof ACTOR_TYPES)[number];

export const DETECTION_RULE_IDS = [
  "r1_bot_allowlist",
  "r2_co_authored_by",
  "r3_agent_session",
  "r4_manual_label",
] as const;

export type DetectionRuleId = (typeof DETECTION_RULE_IDS)[number];

export type DetectionConfidence = "high" | "medium" | "low";

export interface DetectionRuleHit {
  id: DetectionRuleId;
  confidence: DetectionConfidence;
  detail: string;
}

/**
 * Derived AI metadata. Never holds prompt or response text.
 *
 * `actor_is_agent` and `agent_session_id` are InsideMap fields derived from
 * real webhook signals (bot allowlist, trailers, session URLs). They are not
 * GitHub webhook properties.
 */
export interface AiActorMetadata {
  /** True when `actorType` is `ai_agent`. Derived, never ingested as a GitHub field. */
  actorIsAgent: boolean;
  agentVendor: string | null;
  agentName: string | null;
  agentSessionId: string | null;
  sessionUrl: string | null;
  detectionRules: DetectionRuleHit[];
  /** Highest hit, as a 0–1 figure. Null when nothing fired. */
  confidence: number | null;
  /** Human login that initiated the agent, when the payload names one. */
  initiatedBy: string | null;
}

export function isActorType(value: unknown): value is ActorType {
  return typeof value === "string" && (ACTOR_TYPES as readonly string[]).includes(value);
}

/** Null and missing both mean the event was never classified. */
export function actorTypeOf(value: ActorType | null | undefined): ActorType {
  return value ?? "unknown";
}

export function confidenceScore(level: DetectionConfidence): number {
  switch (level) {
    case "high":
      return 0.95;
    case "medium":
      return 0.7;
    case "low":
      return 0.4;
  }
}
