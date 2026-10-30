"use client";

import { ActorBadge } from "@/components/common/actor-badge";
import { Badge } from "@/components/ui/badge";
import type { AiChangeChain, AiChangeChainStep, AiChangeRecord } from "@/types/ai-change";
import { formatLisbonDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";

const STEP_LABEL: Record<AiChangeChainStep["kind"], string> = {
  pr: "PR",
  review: "Review",
  merge: "Merge",
  deploy: "Deploy",
  revert: "Revert",
};

const STEP_VARIANT: Record<AiChangeChainStep["status"], "ok" | "unknown" | "critical"> = {
  done: "ok",
  missing: "unknown",
  alert: "critical",
};

export function ChangeChainPanel({
  changes,
  chain,
  selectedId,
  onSelect,
}: {
  changes: AiChangeRecord[];
  chain: AiChangeChain | undefined;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  return (
    <div className="flex min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-1.5 border-b border-border px-3 py-2">
        <span className="eyebrow">Change chain</span>
        <span className="ml-auto text-2xs text-faint-foreground">Europe/Lisbon</span>
      </div>

      {changes.length === 0 ? (
        <p className="px-3 py-4 text-xs text-muted-foreground">
          No GitHub change records in this window. Unknown is not zero — nothing has been classified
          yet.
        </p>
      ) : (
        <ul className="max-h-28 shrink-0 overflow-y-auto border-b border-border">
          {changes.map((change) => (
            <li key={change.id}>
              <button
                type="button"
                onClick={() => onSelect(change.id)}
                aria-current={change.id === selectedId ? "true" : undefined}
                className={cn(
                  "flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs transition-colors",
                  change.id === selectedId ? "bg-accent" : "hover:bg-accent/50",
                )}
              >
                <ActorBadge actorType={change.actorType} />
                <span className="min-w-0 flex-1 truncate">
                  {change.repository}#{change.prNumber}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {chain && (
        <ol className="space-y-2 px-3 py-3">
          {chain.steps.map((step) => (
            <ChainStep key={step.kind} step={step} htmlUrl={chain.change.htmlUrl} />
          ))}
        </ol>
      )}
    </div>
  );
}

function ChainStep({ step, htmlUrl }: { step: AiChangeChainStep; htmlUrl: string | null }) {
  return (
    <li className="flex items-start gap-2">
      <Badge variant={STEP_VARIANT[step.status]} className="mt-0.5 w-16 justify-center capitalize">
        {STEP_LABEL[step.kind]}
      </Badge>
      <div className="min-w-0 flex-1">
        <p className="truncate text-xs font-medium">{step.detail}</p>
        <p className="mt-0.5 font-mono text-2xs text-faint-foreground">
          {formatLisbonDateTime(step.at)}
        </p>
        {step.actorType && (
          <div className="mt-1">
            <ActorBadge actorType={step.actorType} />
          </div>
        )}
        {step.kind === "pr" && htmlUrl && (
          <a
            href={htmlUrl}
            target="_blank"
            rel="noreferrer"
            className="mt-1 inline-block text-2xs text-primary hover:underline"
          >
            Open on GitHub
          </a>
        )}
      </div>
    </li>
  );
}
