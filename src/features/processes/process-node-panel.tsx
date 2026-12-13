"use client";

import Link from "next/link";
import { Activity, FlaskConical, Radar } from "lucide-react";
import { GitHubRefBadge } from "@/features/events/github-ref-badge";

import { HealthScore } from "@/components/common/health-score";
import { DefinitionRow } from "@/components/common/page-header";
import { StatusBadge } from "@/components/common/status-indicator";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/overlays";
import { useSignals } from "@/hooks/use-insight-queries";
import { SEVERITY_TO_STATUS } from "@/lib/constants";
import { formatDuration, formatNumber, formatPercent } from "@/lib/format";
import type { ProcessDetail, ProcessNodeData } from "@/types/process";

const STAGE_LABEL: Record<ProcessNodeData["stage"], string> = {
  ingest: "Ingest",
  validate: "Validate",
  authorize: "Authorize",
  execute: "Execute",
  settle: "Settle",
  notify: "Notify",
  complete: "Complete",
};

/**
 * Node inspector. Opens over the graph rather than navigating away, because
 * inspecting a step is a glance, not a destination — the operator needs the
 * topology still in view behind it.
 */
export function ProcessNodePanel({
  node,
  process,
  open,
  onOpenChange,
}: {
  node: ProcessNodeData | null;
  process: ProcessDetail | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { data: signals } = useSignals(
    process ? { processIds: [process.id], states: ["active"] } : {},
  );

  if (!node) return null;

  const unknown = node.status === "unknown";
  const relatedSignals = signals?.slice(0, 3) ?? [];

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent widthClassName="sm:max-w-md">
        <SheetHeader>
          <div className="min-w-0">
            <p className="eyebrow">{STAGE_LABEL[node.stage]} step</p>
            <SheetTitle className="mt-0.5 truncate">{node.label}</SheetTitle>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              <StatusBadge status={node.status} />
              {node.ai && <Badge variant="primary">IA</Badge>}
              {node.aiUnreviewed && <Badge variant="critical">Unreviewed AI merge</Badge>}
              {node.external && <Badge variant="outline">External system</Badge>}
              {node.ref && (
                <GitHubRefBadge
                  refName={node.ref}
                  refType={node.refType}
                  eventType={
                    node.refEvent === "create"
                      ? "create.branch"
                      : node.refEvent === "delete"
                        ? "delete.branch"
                        : undefined
                  }
                />
              )}
              {process && (
                <Link
                  href={`/processes/${process.id}`}
                  className="text-2xs text-muted-foreground hover:text-primary hover:underline"
                >
                  {process.name}
                </Link>
              )}
            </div>
          </div>
          <HealthScore score={node.healthScore ?? null} status={node.status} />
        </SheetHeader>

        <SheetBody className="space-y-5 px-5 py-4">
          <section>
            <h3 className="eyebrow mb-2">Step metrics</h3>
            <dl className="divide-y divide-border rounded-md border border-border px-3">
              <DefinitionRow label="Health score">
                {unknown ? <Muted /> : `${node.healthScore} / 100`}
              </DefinitionRow>
              <DefinitionRow label="Latency">
                {unknown ? <Muted /> : formatDuration(node.latencyMs)}
              </DefinitionRow>
              <DefinitionRow label="Error rate">
                {unknown ? (
                  <Muted />
                ) : (
                  <span className={(node.errorRatePct ?? 0) > 1 ? "text-warn" : undefined}>
                    {formatPercent(node.errorRatePct, { decimals: 2 })}
                  </span>
                )}
              </DefinitionRow>
              <DefinitionRow label="Throughput">
                {unknown ? <Muted /> : `${formatNumber(node.throughputPerMin, { compact: true })}/min`}
              </DefinitionRow>
              {node.ref && (
                <DefinitionRow label={node.refEvent === "delete" ? "Deleted ref" : node.refEvent === "create" ? "Created ref" : "Branch"}>
                  <span className="font-mono text-2xs">{node.ref}</span>
                </DefinitionRow>
              )}
              {node.repository && (
                <DefinitionRow label="Repository">
                  <span className="font-mono text-2xs">{node.repository}</span>
                </DefinitionRow>
              )}
              <DefinitionRow label="Share of duration">
                {/* Needs both halves measured: a share of a duration nobody
                    timed is not a small share, it is no answer at all. */}
                {node.latencyMs != null && process?.avgDurationMs != null && !unknown
                  ? formatPercent((node.latencyMs / Math.max(1, process.avgDurationMs)) * 100, {
                      decimals: 0,
                    })
                  : "—"}
              </DefinitionRow>
            </dl>
          </section>

          {process && process.dependencies.length > 0 && (
            <section>
              <h3 className="eyebrow mb-2">Dependencies</h3>
              <ul className="space-y-1">
                {process.dependencies.map((dependency) => (
                  <li
                    key={dependency.id}
                    className="flex items-center gap-2 rounded-md border border-border px-2.5 py-1.5"
                  >
                    <StatusBadge status={dependency.status} showDot label="" className="px-1" />
                    <span className="min-w-0 flex-1 truncate text-xs">{dependency.name}</span>
                    <span className="shrink-0 text-2xs capitalize text-faint-foreground">
                      {dependency.kind.replace("-", " ")}
                    </span>
                    <span data-numeric className="w-12 shrink-0 text-right text-2xs text-muted-foreground">
                      {(dependency.latencyMs ?? 0) > 0 ? formatDuration(dependency.latencyMs) : "—"}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section>
            <h3 className="eyebrow mb-2">Active signals on this process</h3>
            {relatedSignals.length === 0 ? (
              <p className="rounded-md border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">
                No active signals.
              </p>
            ) : (
              <ul className="space-y-1">
                {relatedSignals.map((signal) => (
                  <li key={signal.id}>
                    <Link
                      href={`/signals/${signal.id}`}
                      className="flex items-start gap-2 rounded-md border border-border px-2.5 py-2 transition-colors hover:border-border-strong hover:bg-accent/40"
                    >
                      <StatusBadge
                        status={SEVERITY_TO_STATUS[signal.severity]}
                        label={signal.severity}
                        className="mt-px shrink-0 capitalize"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-xs font-medium">{signal.title}</span>
                        <span data-numeric className="block text-2xs text-faint-foreground">
                          confidence {Math.round(signal.confidence * 100)}%
                        </span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </SheetBody>

        <SheetFooter>
          <Button variant="outline" size="sm" asChild>
            <Link href={`/events?process=${process?.id ?? ""}`}>
              <Activity />
              View timeline
            </Link>
          </Button>
          <Button variant="outline" size="sm" asChild>
            <Link href={`/simulations?process=${process?.id ?? ""}`}>
              <FlaskConical />
              Simulate
            </Link>
          </Button>
          <Button size="sm" asChild>
            <Link href={`/signals?process=${process?.id ?? ""}`}>
              <Radar />
              Investigate
            </Link>
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

function Muted() {
  return <span className="text-faint-foreground">Not measurable</span>;
}
