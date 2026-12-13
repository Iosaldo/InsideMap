"use client";

import { GitBranch, GitBranchPlus, GitPullRequestClosed } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { gitHubRefEvent } from "@/lib/api/events.api";

export function GitHubRefBadge({
  refName,
  refType,
  eventType,
  className,
}: {
  refName: string;
  refType?: "branch" | "tag" | string | null;
  eventType?: string;
  className?: string;
}) {
  const lifecycle = eventType ? gitHubRefEvent(eventType) : null;
  const Icon =
    lifecycle === "create" ? GitBranchPlus : lifecycle === "delete" ? GitPullRequestClosed : GitBranch;
  const label =
    lifecycle === "create"
      ? `${refName} created`
      : lifecycle === "delete"
        ? `${refName} deleted`
        : refName;
  const title =
    lifecycle === "create"
      ? `GitHub ${refType ?? "branch"} created: ${refName}`
      : lifecycle === "delete"
        ? `GitHub ${refType ?? "branch"} deleted: ${refName}`
        : `GitHub ${refType ?? "branch"}: ${refName}`;

  return (
    <Badge
      variant={lifecycle === "create" ? "ok" : lifecycle === "delete" ? "warn" : "info"}
      className={cn("max-w-full gap-1 font-mono", className)}
      title={title}
    >
      <Icon className="size-2.5 shrink-0" aria-hidden />
      <span className="truncate">{label}</span>
    </Badge>
  );
}
