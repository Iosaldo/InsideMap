import { describe, expect, it } from "vitest";

import { annotateGraphWithAi, pickChange } from "./ai-graph";
import type { AiChangeRecord } from "@/types/ai-change";
import type { ProcessGraph, ProcessNodeData } from "@/types/process";

function change(overrides: Partial<AiChangeRecord>): AiChangeRecord {
  return {
    id: "aic",
    organizationId: "org",
    source: "github",
    repository: "acme/api",
    prNumber: 1,
    actorType: "human",
    actorLogin: "ada",
    aiAgentVendor: null,
    aiAgentSessionId: null,
    baseRef: "main",
    headSha: "a",
    mergeCommitSha: "m",
    openedAt: 1,
    firstReviewAt: 2,
    firstHumanApprovalAt: 2,
    humanReviewCount: 1,
    mergedAt: 3,
    mergedBy: "ada",
    deployedAt: 4,
    deployOutcome: "success",
    revertedAt: null,
    processId: "github-acme-api-ci",
    title: "x",
    htmlUrl: "https://github.com/acme/api/pull/1",
    ...overrides,
  };
}

function graph(): ProcessGraph {
  const data: ProcessNodeData = {
    nodeId: "execute",
    label: "Execute",
    stage: "execute",
    status: "unknown",
    signalCount: 0,
  };
  return {
    processId: "github-acme-api-ci",
    nodes: [
      {
        id: "execute",
        position: { x: 0, y: 0 },
        width: 170,
        height: 80,
        data,
        type: "processNode",
      },
    ],
    edges: [{ id: "e1", source: "a", target: "b", data: {} }],
  };
}

describe("annotateGraphWithAi", () => {
  it("leaves a graph untouched when nothing is AI", () => {
    const original = graph();
    expect(annotateGraphWithAi(original, [change({})])).toBe(original);
  });

  it("marks nodes and unreviewed edges when an AI PR merged without approval", () => {
    const annotated = annotateGraphWithAi(graph(), [
      change({
        actorType: "ai_agent",
        firstHumanApprovalAt: null,
        mergedAt: 3,
      }),
    ]);
    expect(annotated.nodes[0]?.data.ai).toBe(true);
    expect(annotated.nodes[0]?.data.aiUnreviewed).toBe(true);
    expect(annotated.edges[0]?.data.aiUnreviewed).toBe(true);
  });
});

describe("pickChange", () => {
  it("prefers an unreviewed AI merge over a reviewed one", () => {
    const reviewed = change({ id: "ok", actorType: "ai_agent", firstHumanApprovalAt: 2 });
    const alert = change({
      id: "alert",
      actorType: "ai_agent",
      prNumber: 2,
      firstHumanApprovalAt: null,
    });
    expect(pickChange([reviewed, alert])?.id).toBe("alert");
  });
});
