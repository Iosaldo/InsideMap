import type { AiChangeRecord } from "@/types/ai-change";
import type { ProcessGraph } from "@/types/process";

/**
 * Overlays AI-change flags onto a declared process topology.
 *
 * The graph itself is still the organisation's process map. These flags only
 * tell the canvas which nodes and edges currently carry AI-authored work, so
 * the "AI" filter and the unreviewed-merge stroke have something to read.
 */
export function annotateGraphWithAi(
  graph: ProcessGraph,
  changes: readonly AiChangeRecord[],
): ProcessGraph {
  const hasAi = changes.some((change) => change.actorType === "ai_agent");
  const hasUnreviewed = changes.some(
    (change) =>
      change.actorType === "ai_agent" &&
      change.mergedAt !== null &&
      change.firstHumanApprovalAt === null,
  );
  if (!hasAi && !hasUnreviewed) return graph;

  return {
    ...graph,
    nodes: graph.nodes.map((node) => ({
      ...node,
      data: {
        ...node.data,
        ai: hasAi || node.data.ai === true,
        aiUnreviewed: hasUnreviewed || node.data.aiUnreviewed === true,
      },
    })),
    edges: graph.edges.map((edge) => ({
      ...edge,
      data: {
        ...edge.data,
        aiUnreviewed: hasUnreviewed || edge.data.aiUnreviewed === true,
      },
    })),
  };
}

/** Prefer an unreviewed AI merge, then any AI change, then the most recent row. */
export function pickChange(changes: readonly AiChangeRecord[]): AiChangeRecord | null {
  return (
    changes.find(
      (change) =>
        change.actorType === "ai_agent" &&
        change.mergedAt !== null &&
        change.firstHumanApprovalAt === null,
    ) ??
    changes.find((change) => change.actorType === "ai_agent") ??
    changes[0] ??
    null
  );
}
