import type { ProcessNodeData } from "@/types/process";

export type GraphFilter = "all" | "healthy" | "at-risk" | "critical" | "ai";

export function matchesFilter(node: ProcessNodeData, filter: GraphFilter) {
  if (filter === "all") return true;
  if (filter === "ai") return node.ai === true;
  if (filter === "healthy") return node.status === "normal";
  if (filter === "at-risk") return node.status === "warning" || node.status === "critical";
  return node.status === "critical";
}
