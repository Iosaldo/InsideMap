import { describe, expect, it } from "vitest";

import { sequentialIds, T0 } from "../../../test/support/factories";
import type { AiChangeRecord } from "./ai-change";
import { evaluateUnreviewedMerge, toUnreviewedMergeSignal, UNREVIEWED_MERGE_DETECTOR } from "./unreviewed-merge";

function record(overrides: Partial<AiChangeRecord> = {}): AiChangeRecord {
  return {
    id: "aic_1",
    organizationId: "org_test",
    source: "github",
    repository: "acme/api",
    prNumber: 7,
    actorType: "ai_agent",
    actorLogin: "copilot-swe-agent[bot]",
    aiAgentVendor: "github_copilot",
    aiAgentSessionId: null,
    baseRef: "main",
    headSha: "abc",
    mergeCommitSha: "deadbeef",
    openedAt: T0,
    firstReviewAt: null,
    firstHumanApprovalAt: null,
    humanReviewCount: 0,
    mergedAt: T0 + 1_000,
    mergedBy: "ada",
    deployedAt: null,
    deployOutcome: null,
    revertedAt: null,
    revertOfId: null,
    linkedSignalIds: [],
    additions: 10,
    deletions: 2,
    changedFiles: 1,
    changedFilePaths: ["src/a.ts"],
    followUpFixes: [],
    processId: "github-acme-api-ci",
    reviewEventsSubscribed: true,
    title: "Add login",
    htmlUrl: "https://github.com/acme/api/pull/7",
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

describe("evaluateUnreviewedMerge", () => {
  it("fires for an AI PR merged with no human approval", () => {
    expect(evaluateUnreviewedMerge(record())).toBe("finding");
    const signal = toUnreviewedMergeSignal(record(), sequentialIds(), T0);
    expect(signal.detector).toBe(UNREVIEWED_MERGE_DETECTOR);
    expect(signal.category).toBe("failure-risk");
    expect(signal.severity).toBe("high");
    expect(signal.fingerprint).toContain("acme/api#7");
  });

  it("stays silent when a human approved", () => {
    expect(evaluateUnreviewedMerge(record({ firstHumanApprovalAt: T0 + 500, humanReviewCount: 1 }))).toBe(
      "none",
    );
  });

  it("stays silent when the only review was by an AI (no firstHumanApprovalAt)", () => {
    expect(evaluateUnreviewedMerge(record({ firstReviewAt: T0 + 500, firstHumanApprovalAt: null }))).toBe(
      "finding",
    );
  });

  it("stays silent for a human-authored PR", () => {
    expect(evaluateUnreviewedMerge(record({ actorType: "human", actorLogin: "ada" }))).toBe("none");
  });

  it("uses medium severity off the default branch", () => {
    const signal = toUnreviewedMergeSignal(record({ baseRef: "feature/login" }), sequentialIds(), T0);
    expect(signal.severity).toBe("medium");
  });
});
