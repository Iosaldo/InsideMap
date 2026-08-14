"use client";

import { useEffect, useMemo, useState } from "react";
import { Layers } from "lucide-react";

import { ProcessGraphCanvas } from "@/features/processes/process-graph";
import { ProcessNodePanel } from "@/features/processes/process-node-panel";
import { HealthBar } from "@/components/common/health-score";
import { ErrorState, RowSkeleton } from "@/components/common/states";
import { StatusDot } from "@/components/common/status-indicator";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/primitives";
import { useProcess, useProcessGraph, useProcesses } from "@/hooks/use-insight-queries";
import { cn } from "@/lib/utils";
import type { ProcessNodeData } from "@/types/process";

/**
 * Two-pane map: process picker on the left, topology on the right.
 *
 * A single combined graph of all 124 processes would be unreadable, so the
 * product commits to one process at a time and makes switching cheap.
 */
export function ProcessMapView({ initialProcessId }: { initialProcessId?: string }) {
  const { data: processes, isLoading: loadingList, error: listError, refetch } = useProcesses();
  const [processId, setProcessId] = useState<string | undefined>(initialProcessId);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [fullscreen, setFullscreen] = useState(false);

  // Default to the least healthy process — that is what the operator came for.
  useEffect(() => {
    if (!processId && processes?.length) setProcessId(processes[0].id);
  }, [processes, processId]);

  const { data: graph, isLoading: loadingGraph, error: graphError } = useProcessGraph(
    processId ?? "",
    Boolean(processId),
  );
  const { data: process } = useProcess(processId ?? "", Boolean(processId));

  const selectedNode = useMemo<ProcessNodeData | null>(() => {
    if (!graph || !selectedNodeId) return null;
    return graph.nodes.find((node) => node.id === selectedNodeId)?.data ?? null;
  }, [graph, selectedNodeId]);

  return (
    <div
      className={cn(
        "grid min-h-0 gap-3",
        fullscreen ? "fixed inset-0 z-50 bg-background p-3" : "lg:grid-cols-[15rem_minmax(0,1fr)]",
      )}
    >
      {!fullscreen && (
        <Card className="flex max-h-[calc(100dvh-11rem)] min-h-0 flex-col overflow-hidden">
          <div className="flex shrink-0 items-center gap-1.5 border-b border-border px-3 py-2">
            <Layers className="size-3.5 text-faint-foreground" />
            <span className="eyebrow">Processes</span>
            {processes && (
              <span data-numeric className="ml-auto text-2xs text-faint-foreground">
                {processes.length}
              </span>
            )}
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto">
            {loadingList && <RowSkeleton rows={8} />}
            {listError && <ErrorState error={listError} onRetry={() => refetch()} compact className="m-3" />}
            <ul>
              {processes?.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => {
                      setProcessId(item.id);
                      setSelectedNodeId(null);
                    }}
                    aria-current={item.id === processId ? "true" : undefined}
                    className={cn(
                      "flex w-full items-center gap-2 border-l-2 px-3 py-2 text-left transition-colors",
                      item.id === processId
                        ? "border-primary bg-accent"
                        : "border-transparent hover:bg-accent/50",
                    )}
                  >
                    <StatusDot status={item.status} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-medium">{item.name}</span>
                      <span className="mt-0.5 block">
                        <HealthBar score={item.healthScore} status={item.status} />
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </Card>
      )}

      <Card
        className={cn(
          "relative min-h-0 overflow-hidden bg-surface-sunken",
          fullscreen ? "h-full" : "h-[calc(100dvh-11rem)] min-h-[28rem]",
        )}
      >
        {loadingGraph && (
          <div className="flex size-full flex-col gap-4 p-6">
            <Skeleton className="h-7 w-40" />
            <div className="flex flex-1 items-center justify-center gap-6">
              {Array.from({ length: 5 }, (_, i) => (
                <Skeleton key={i} className="h-20 w-40" />
              ))}
            </div>
          </div>
        )}

        {graphError && <ErrorState error={graphError} className="m-6" />}

        {graph && !loadingGraph && (
          <ProcessGraphCanvas
            graph={graph}
            selectedNodeId={selectedNodeId}
            onSelectNode={setSelectedNodeId}
            fullscreenTarget={() => setFullscreen((value) => !value)}
            isFullscreen={fullscreen}
          />
        )}
      </Card>

      <ProcessNodePanel
        node={selectedNode}
        process={process}
        open={Boolean(selectedNode)}
        onOpenChange={(open) => !open && setSelectedNodeId(null)}
      />
    </div>
  );
}
