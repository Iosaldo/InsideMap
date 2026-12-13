"use client";

import { memo } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { ExternalLink, GitBranch, GitBranchPlus, GitPullRequestClosed, TriangleAlert } from "lucide-react";

import { STATUS_LABEL, STATUS_STYLE } from "@/lib/constants";
import { formatDuration, formatNumber, formatPercent } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { ProcessNodeData } from "@/types/process";

/**
 * A graph node has to carry five facts in about 170×80px without becoming a
 * dense grey block. The solution: status is a coloured left rail (not a fill, so
 * it never fights the text), the label is the only bold element, and the three
 * metrics sit in a fixed grid so the eye learns their positions across nodes.
 */
export const ProcessGraphNode = memo(function ProcessGraphNode({
  data,
  selected,
}: NodeProps & { data: ProcessNodeData }) {
  const style = STATUS_STYLE[data.status];
  const unknown = data.status === "unknown";

  return (
    <div
      className={cn(
        "relative flex size-full flex-col overflow-hidden rounded-md border bg-surface transition-shadow",
        selected ? "border-primary shadow-panel" : "border-border hover:border-border-strong",
        data.status === "critical" && !selected && "border-critical-border",
      )}
    >
      <Handle
        type="target"
        position={Position.Left}
        className="!border-surface !bg-border-strong"
        isConnectable={false}
      />

      <span aria-hidden className={cn("absolute inset-y-0 left-0 w-1", style.dot)} />

      <div className="py-2 pl-3 pr-2.5">
        <div className="flex items-start gap-1.5">
          <span className="min-w-0 flex-1 truncate text-[0.6875rem] font-semibold leading-4">
            {data.label}
          </span>
          {data.refEvent === "create" && (
            <span className="shrink-0 rounded border border-ok-border bg-ok-bg px-1 text-[0.5rem] uppercase tracking-wider text-ok">
              created
            </span>
          )}
          {data.refEvent === "delete" && (
            <span className="shrink-0 rounded border border-warn-border bg-warn-bg px-1 text-[0.5rem] uppercase tracking-wider text-warn">
              deleted
            </span>
          )}
          {data.external && (
            <ExternalLink className="mt-px size-2.5 shrink-0 text-faint-foreground" aria-label="External system" />
          )}
          {data.ai && (
            <span className="rounded border border-primary/40 bg-primary-muted px-1 text-[0.5rem] font-semibold uppercase tracking-wider text-primary">
              IA
            </span>
          )}
          {data.signalCount > 0 && (
            <span
              className={cn("flex shrink-0 items-center gap-0.5 text-[0.5625rem] font-medium", style.text)}
              title={`${data.signalCount} active signals`}
            >
              <TriangleAlert className="size-2.5" />
              {data.signalCount}
            </span>
          )}
        </div>

        <div className="mt-0.5 flex items-center gap-1">
          <span className={cn("size-1.5 rounded-full", style.dot)} aria-hidden />
          <span className="text-[0.5625rem] uppercase tracking-wider text-faint-foreground">
            {STATUS_LABEL[data.status]}
          </span>
          {data.ref && (
            <span
              className="ml-auto flex min-w-0 max-w-[7rem] items-center gap-0.5 truncate font-mono text-[0.5625rem] text-muted-foreground"
              title={githubRefTitle(data)}
            >
              <GitHubNodeIcon event={data.refEvent} />
              <span className="truncate">{data.ref}</span>
            </span>
          )}
          {!unknown && !data.ref && (
            <span data-numeric className={cn("ml-auto text-[0.625rem] font-semibold tabular-nums", style.text)}>
              {data.healthScore}
            </span>
          )}
        </div>

        <dl className="mt-1.5 grid grid-cols-3 gap-1 border-t border-border pt-1.5">
          <Metric label="lat" value={unknown ? "—" : formatDuration(data.latencyMs)} />
          <Metric
            label="err"
            value={unknown ? "—" : formatPercent(data.errorRatePct, { decimals: 1 })}
            tone={(data.errorRatePct ?? 0) > 2 ? "critical" : (data.errorRatePct ?? 0) > 1 ? "warn" : undefined}
          />
          <Metric label="rate" value={unknown ? "—" : formatNumber(data.throughputPerMin, { compact: true })} />
        </dl>
      </div>

      <Handle
        type="source"
        position={Position.Right}
        className="!border-surface !bg-border-strong"
        isConnectable={false}
      />
    </div>
  );
});

function GitHubNodeIcon({ event }: { event?: "create" | "delete" }) {
  const Icon = event === "create" ? GitBranchPlus : event === "delete" ? GitPullRequestClosed : GitBranch;
  return <Icon className="size-2.5 shrink-0" aria-hidden />;
}

function githubRefTitle(data: ProcessNodeData): string {
  if (data.refEvent === "create") return `GitHub branch created: ${data.ref}`;
  if (data.refEvent === "delete") return `GitHub branch deleted: ${data.ref}`;
  return `GitHub ${data.refType ?? "branch"}: ${data.ref}`;
}

function Metric({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: "warn" | "critical";
}) {
  return (
    <div className="min-w-0">
      <dt className="text-[0.5rem] uppercase tracking-wider text-faint-foreground">{label}</dt>
      <dd
        data-numeric
        className={cn(
          "truncate text-[0.625rem] tabular-nums",
          tone === "critical" && "text-critical",
          tone === "warn" && "text-warn",
        )}
      >
        {value}
      </dd>
    </div>
  );
}
