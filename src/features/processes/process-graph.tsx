"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Edge,
  type Node,
  type NodeMouseHandler,
} from "@xyflow/react";
import { GitBranch, Maximize2, Minimize2 } from "lucide-react";

import "@xyflow/react/dist/style.css";

import { ProcessGraphNode } from "@/features/processes/process-node";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/primitives";
import { FacetFilter } from "@/components/common/filter-bar";
import { InfoTooltip } from "@/components/ui/overlays";
import { STATUS_STYLE } from "@/lib/constants";
import { cn } from "@/lib/utils";
import type { HealthStatus } from "@/types/common";
import type { ProcessGraph as ProcessGraphModel, ProcessNodeData } from "@/types/process";

const nodeTypes = { processNode: ProcessGraphNode };

export type GraphFilter = "all" | "healthy" | "at-risk" | "critical";

const FILTERS: Array<{ value: GraphFilter; label: string }> = [
  { value: "all", label: "All" },
  { value: "healthy", label: "Healthy" },
  { value: "at-risk", label: "At risk" },
  { value: "critical", label: "Critical" },
];

function matchesFilter(status: HealthStatus, filter: GraphFilter) {
  if (filter === "all") return true;
  if (filter === "healthy") return status === "normal";
  if (filter === "at-risk") return status === "warning" || status === "critical";
  return status === "critical";
}

export function ProcessGraphCanvas(props: ProcessGraphCanvasProps) {
  // React Flow needs its provider above any component calling useReactFlow.
  return (
    <ReactFlowProvider>
      <Canvas {...props} />
    </ReactFlowProvider>
  );
}

interface ProcessGraphCanvasProps {
  graph: ProcessGraphModel;
  selectedNodeId?: string | null;
  onSelectNode?: (nodeId: string | null) => void;
  className?: string;
  showMiniMap?: boolean;
  fullscreenTarget?: () => void;
  isFullscreen?: boolean;
}

function Canvas({
  graph,
  selectedNodeId,
  onSelectNode,
  className,
  showMiniMap = true,
  fullscreenTarget,
  isFullscreen,
}: ProcessGraphCanvasProps) {
  const [filter, setFilter] = useState<GraphFilter>("all");
  const [branches, setBranches] = useState<string[]>([]);
  const { fitView } = useReactFlow();
  const availableBranches = graph.branches ?? [];

  const nodes = useMemo<Node[]>(
    () =>
      graph.nodes.map((node) => {
        const healthDimmed = !matchesFilter(node.data.status, filter);
        const branchDimmed =
          branches.length > 0 &&
          typeof node.data.ref === "string" &&
          node.data.ref.length > 0 &&
          !branches.includes(node.data.ref);
        const dimmed = healthDimmed || branchDimmed;
        return {
          id: node.id,
          type: node.type,
          position: node.position,
          width: node.width,
          height: node.height,
          data: node.data,
          selected: node.id === selectedNodeId,
          // Filtering dims rather than removes: hiding nodes would break the
          // reader's mental model of the process shape.
          style: dimmed ? { opacity: 0.22, filter: "saturate(0.3)" } : undefined,
          draggable: false,
        };
      }),
    [graph.nodes, filter, branches, selectedNodeId],
  );

  const edges = useMemo<Edge[]>(
    () =>
      graph.edges.map((edge) => {
        const status = edge.data.status;
        const emphasised = status === "critical" || status === "warning";
        return {
          id: edge.id,
          source: edge.source,
          target: edge.target,
          label: edge.label,
          type: "smoothstep",
          animated: status === "critical",
          labelStyle: {
            fill: "var(--faint-foreground)",
            fontSize: 9,
            textTransform: "uppercase",
            letterSpacing: "0.04em",
          },
          labelBgStyle: { fill: "var(--surface)" },
          labelBgPadding: [4, 2] as [number, number],
          labelBgBorderRadius: 3,
          style: {
            stroke: emphasised ? STATUS_STYLE[status].chart : "var(--border-strong)",
            strokeWidth: emphasised ? 1.75 : 1.25,
          },
        };
      }),
    [graph.edges],
  );

  /**
   * React Flow is driven through its own state hooks rather than raw props.
   *
   * Node measurements arrive as change events, and without a change handler
   * they never reach the store — which means edges have no endpoints to draw
   * between and the graph renders as floating boxes with no connections.
   */
  const [flowNodes, setFlowNodes, onNodesChange] = useNodesState<Node>(nodes);
  const [flowEdges, setFlowEdges, onEdgesChange] = useEdgesState<Edge>(edges);

  // Merge incoming node data over the stored node so measurements survive a
  // filter or selection change.
  useEffect(() => {
    setFlowNodes((current) => {
      const previous = new Map(current.map((node) => [node.id, node]));
      return nodes.map((node) => ({ ...previous.get(node.id), ...node }));
    });
  }, [nodes, setFlowNodes]);

  useEffect(() => {
    setFlowEdges(edges);
  }, [edges, setFlowEdges]);

  const handleNodeClick = useCallback<NodeMouseHandler>(
    (_event, node) => onSelectNode?.(node.id),
    [onSelectNode],
  );

  // Re-fit whenever the underlying process changes, not on every render.
  useEffect(() => {
    const timer = setTimeout(() => fitView({ padding: 0.16, duration: 320 }), 60);
    return () => clearTimeout(timer);
  }, [graph.processId, fitView]);

  return (
    <div className={cn("relative size-full", className)}>
      <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-start justify-between gap-2 p-2.5">
        <div className="pointer-events-auto flex flex-wrap items-center gap-1.5">
          <ToggleGroup
            type="single"
            value={filter}
            onValueChange={(value) => value && setFilter(value as GraphFilter)}
            className="bg-surface/90 backdrop-blur-sm"
          >
            {FILTERS.map((option) => (
              <ToggleGroupItem key={option.value} value={option.value}>
                {option.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          {availableBranches.length > 0 && (
            <FacetFilter
              label="Branch"
              icon={GitBranch}
              options={availableBranches.map((ref) => ({ value: ref, label: ref }))}
              selected={branches}
              onChange={setBranches}
            />
          )}
        </div>

        <div className="pointer-events-auto flex items-center gap-1.5">
          <GraphLegend />
          {fullscreenTarget && (
            <InfoTooltip content={isFullscreen ? "Exit fullscreen" : "Fullscreen"}>
              <Button
                variant="outline"
                size="icon-sm"
                onClick={fullscreenTarget}
                className="bg-surface/90 backdrop-blur-sm"
                aria-label={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
              >
                {isFullscreen ? <Minimize2 /> : <Maximize2 />}
              </Button>
            </InfoTooltip>
          )}
        </div>
      </div>

      <ReactFlow
        nodes={flowNodes}
        edges={flowEdges}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        nodeTypes={nodeTypes}
        onNodeClick={handleNodeClick}
        onPaneClick={() => onSelectNode?.(null)}
        fitView
        fitViewOptions={{ padding: 0.16 }}
        minZoom={0.35}
        maxZoom={2}
        proOptions={{ hideAttribution: true }}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable
        className="bg-transparent"
      >
        <Background variant={BackgroundVariant.Dots} gap={16} size={1} color="var(--grid-line)" />
        <Controls
          showInteractive={false}
          className="!bottom-3 !left-3 overflow-hidden !rounded-md !border !border-border !shadow-none"
        />
        {showMiniMap && (
          <MiniMap
            pannable
            zoomable
            className="!bottom-3 !right-3 !h-20 !w-32"
            maskColor="var(--scrim)"
            nodeColor={(node) => STATUS_STYLE[(node.data as ProcessNodeData).status].chart}
            nodeStrokeWidth={0}
          />
        )}
      </ReactFlow>
    </div>
  );
}

function GraphLegend() {
  return (
    <ul className="hidden items-center gap-2.5 rounded-md border border-border bg-surface/90 px-2 py-1 text-2xs text-muted-foreground backdrop-blur-sm sm:flex">
      {(["normal", "warning", "critical", "unknown"] as HealthStatus[]).map((status) => (
        <li key={status} className="flex items-center gap-1 capitalize">
          <span aria-hidden className={cn("size-1.5 rounded-full", STATUS_STYLE[status].dot)} />
          {status}
        </li>
      ))}
    </ul>
  );
}
