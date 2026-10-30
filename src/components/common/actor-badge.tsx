import { Badge } from "@/components/ui/badge";
import type { ActorType } from "@/types/ai-change";

const LABEL: Record<ActorType, string> = {
  human: "Human",
  ai_agent: "AI agent",
  automation: "Automation",
  unknown: "Unknown",
};

const VARIANT: Record<ActorType, "ok" | "primary" | "outline" | "unknown"> = {
  human: "ok",
  ai_agent: "primary",
  automation: "outline",
  unknown: "unknown",
};

export function ActorBadge({
  actorType,
  rules,
}: {
  actorType: ActorType | null | undefined;
  rules?: Array<{ id: string; detail: string }>;
}) {
  const type = actorType ?? "unknown";
  const title = rules?.map((rule) => rule.detail).join(" · ");
  return (
    <Badge variant={VARIANT[type]} title={title} data-actor-type={type}>
      {LABEL[type]}
    </Badge>
  );
}
