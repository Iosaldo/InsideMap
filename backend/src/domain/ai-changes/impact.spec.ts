import { describe, expect, it } from "vitest";

import { makeEvent, T0 } from "../../../test/support/factories";
import type { AiChangeRecord } from "./ai-change";
import {
  addActor,
  buildImpactSnapshot,
  emptyCounts,
  percentages,
  reworkSegment,
} from "./impact";

const DAY = 24 * 60 * 60 * 1000;

function change(overrides: Partial<AiChangeRecord>): AiChangeRecord {
  return {
    id: "aic",
    organizationId: "org_test",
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
    openedAt: T0,
    firstReviewAt: T0,
    firstHumanApprovalAt: T0,
    humanReviewCount: 1,
    mergedAt: T0,
    mergedBy: "ada",
    deployedAt: T0,
    deployOutcome: "success",
    revertedAt: null,
    revertOfId: null,
    linkedSignalIds: [],
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    changedFilePaths: ["a.ts"],
    followUpFixes: [],
    processId: "github-acme-api-ci",
    reviewEventsSubscribed: true,
    title: "x",
    htmlUrl: "https://github.com/acme/api/pull/1",
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

describe("impact metrics", () => {
  it("never treats unknown as zero in percentages", () => {
    let counts = emptyCounts();
    counts = addActor(counts, "unknown");
    counts = addActor(counts, "unknown");
    expect(percentages(counts)).toEqual({ aiPct: null, humanPct: null, automationPct: null });
    expect(counts.unknown).toBe(2);
    expect(counts.classified).toBe(0);
  });

  it("computes AI vs human share only among classified events", () => {
    const events = [
      makeEvent({ source: "github", eventType: "push", actorType: "ai_agent" }),
      makeEvent({ source: "github", eventType: "push", actorType: "human" }),
      makeEvent({ source: "github", eventType: "push", actorType: "unknown" }),
      makeEvent({ source: "github", eventType: "push" }),
    ];
    const snapshot = buildImpactSnapshot({
      events,
      changes: [],
      from: T0,
      to: T0 + DAY,
      minSample: 10,
    });
    const commit = snapshot.steps.find((step) => step.step === "commit");
    expect(commit?.counts.classified).toBe(2);
    expect(commit?.counts.unknown).toBe(2);
    expect(commit?.aiPct).toBe(0.5);
    expect(commit?.humanPct).toBe(0.5);
    expect(snapshot.coverage.unknown).toBe(2);
    expect(snapshot.coverage.classifiedPct).toBe(0.5);
  });

  it("hides the AI vs human comparison when n is below the floor", () => {
    const changes = [
      change({ id: "a", actorType: "ai_agent", prNumber: 1, revertedAt: T0 + 1_000 }),
      change({ id: "h", actorType: "human", prNumber: 2 }),
    ];
    const snapshot = buildImpactSnapshot({
      events: [],
      changes,
      from: T0 - 1,
      to: T0 + DAY,
      minSample: 10,
    });
    expect(snapshot.rework.comparisonHidden).toBe(true);
    expect(snapshot.rework.ai_agent).toBeNull();
    expect(snapshot.rework.human).toBeNull();
    // Unknown stays visible even when the comparison is hidden.
    expect(snapshot.rework.unknown.merged).toBe(0);
  });

  it("counts reverts and in-window follow-up fixes, ignoring later ones", () => {
    const records = [
      change({
        id: "ai1",
        actorType: "ai_agent",
        prNumber: 1,
        revertedAt: T0 + 2_000,
        followUpFixes: [
          { at: T0 + 3 * DAY, sha: "fix1" },
          { at: T0 + 30 * DAY, sha: "too-late" },
        ],
      }),
      change({ id: "ai2", actorType: "ai_agent", prNumber: 2 }),
    ];
    const segment = reworkSegment("ai_agent", records, T0 - 1, T0 + 40 * DAY, 14);
    expect(segment.merged).toBe(2);
    expect(segment.reverted).toBe(1);
    expect(segment.followUpFixes).toBe(1);
    expect(segment.rate).toBe(1);
  });

  it("returns null rates when there are no merges, not zero", () => {
    const segment = reworkSegment("human", [], T0, T0 + DAY, 14);
    expect(segment.merged).toBe(0);
    expect(segment.rate).toBeNull();
  });
});
