import { describe, expect, it } from "vitest";

import { makeEvent } from "../../../test/support/factories";
import { decorateAuthoredGraph, synthesizeGitHubGraph } from "./github-process-graph";

describe("synthesizeGitHubGraph", () => {
  it("builds repo, branch, create, CI and delete nodes from GitHub events", () => {
    const events = [
      makeEvent({
        source: "github",
        eventType: "create.branch",
        outcome: "neutral",
        metadata: { ref: "feature-x", refType: "branch", repository: "acme/api" },
      }),
      makeEvent({
        source: "github",
        eventType: "workflow_run.completed",
        outcome: "success",
        metadata: { ref: "feature-x", refType: "branch", repository: "acme/api" },
      }),
      makeEvent({
        source: "github",
        eventType: "delete.branch",
        outcome: "neutral",
        metadata: { ref: "old", refType: "branch", repository: "acme/api" },
      }),
    ];

    const graph = synthesizeGitHubGraph(events);

    expect(graph.branches).toEqual(["feature-x", "old"]);
    expect(graph.nodes.map((node) => node.data.label)).toEqual(
      expect.arrayContaining(["acme/api", "feature-x", "Branch created", "CI", "old", "Branch deleted"]),
    );
    expect(graph.nodes.find((node) => node.data.refEvent === "create")?.data.ref).toBe("feature-x");
    expect(graph.nodes.find((node) => node.data.refEvent === "delete")?.data.ref).toBe("old");
  });
});

describe("decorateAuthoredGraph", () => {
  it("annotates authored nodes with the latest GitHub ref and appends lifecycle nodes", () => {
    const authored = {
      nodes: [
        {
          id: "step-1",
          position: { x: 0, y: 0 },
          width: 220,
          height: 96,
          type: "processNode" as const,
          data: {
            nodeId: "step-1",
            label: "Build",
            stage: "execute" as const,
            status: "unknown" as const,
            external: false,
            signalCount: 0,
          },
        },
      ],
      edges: [],
    };

    const decorated = decorateAuthoredGraph(authored, [
      makeEvent({
        source: "github",
        eventType: "create.branch",
        outcome: "neutral",
        timestamp: 2,
        metadata: { ref: "feat", refType: "branch", repository: "acme/api" },
      }),
    ]);

    expect(decorated.branches).toEqual(["feat"]);
    expect(decorated.nodes[0]?.data.ref).toBe("feat");
    expect(decorated.nodes.some((node) => node.data.refEvent === "create")).toBe(true);
  });
});
