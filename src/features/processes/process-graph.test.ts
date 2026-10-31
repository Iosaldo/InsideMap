import { describe, expect, it } from "vitest";

import { matchesFilter, type GraphFilter } from "./process-graph-filter";
import type { ProcessNodeData } from "@/types/process";

function node(overrides: Partial<ProcessNodeData> = {}): ProcessNodeData {
  return {
    nodeId: "n",
    label: "Execute",
    stage: "execute",
    status: "normal",
    signalCount: 0,
    ...overrides,
  };
}

describe("matchesFilter", () => {
  it("keeps AI nodes only on the AI filter", () => {
    const ai = node({ ai: true, status: "unknown" });
    const human = node({ status: "critical" });
    expect(matchesFilter(ai, "ai")).toBe(true);
    expect(matchesFilter(human, "ai")).toBe(false);
    expect(matchesFilter(ai, "all")).toBe(true);
  });

  it("does not treat an unmarked node as AI", () => {
    expect(matchesFilter(node(), "ai" satisfies GraphFilter)).toBe(false);
  });
});
