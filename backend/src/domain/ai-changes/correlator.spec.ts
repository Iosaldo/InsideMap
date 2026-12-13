import { describe, expect, it } from "vitest";

import { makeEvent, T0 } from "../../../test/support/factories";
import { applyGithubEvent, isHumanReview, shouldAlertUnreviewed } from "./correlator";
import type { AiChangeRecord } from "./ai-change";
import type { CanonicalEvent } from "../events/canonical-event";

const ids = { n: 0, generate: (prefix: string) => `${prefix}_${++ids.n}` };

function githubEvent(overrides: Partial<CanonicalEvent> = {}): CanonicalEvent {
  return makeEvent({
    source: "github",
    eventType: "pull_request.opened",
    actorType: "ai_agent",
    actorLogin: "copilot-swe-agent[bot]",
    metadata: {
      repository: "acme/api",
      pr: {
        number: 7,
        merged: false,
        base: "main",
        headSha: "abc",
        title: "Add login",
        htmlUrl: "https://github.com/acme/api/pull/7",
      },
    },
    payload: { repository: { full_name: "acme/api" } },
    ...overrides,
  });
}

function emptyInput(event: CanonicalEvent, current: AiChangeRecord | null = null) {
  ids.n = 0;
  return {
    event,
    current,
    bySha: null as AiChangeRecord | null,
    generateId: ids.generate,
    now: T0,
    reviewEventsSubscribed: true,
  };
}

describe("applyGithubEvent", () => {
  it("opens a change record from pull_request.opened", () => {
    const result = applyGithubEvent(emptyInput(githubEvent()));
    expect(result.record?.prNumber).toBe(7);
    expect(result.record?.actorType).toBe("ai_agent");
    expect(result.record?.openedAt).toBe(T0);
    expect(result.record?.processId).toBe("github-acme-api-ci");
    expect(result.raisedUnreviewedMerge).toBe(false);
  });

  it("is idempotent under redelivery of the same opened event", () => {
    const first = applyGithubEvent(emptyInput(githubEvent()));
    const second = applyGithubEvent(emptyInput(githubEvent(), first.record));
    expect(second.record?.id).toBe(first.record?.id);
    expect(second.record?.openedAt).toBe(first.record?.openedAt);
    expect(second.record?.humanReviewCount).toBe(0);
  });

  it("records a human approval and does not alert on merge", () => {
    const opened = applyGithubEvent(emptyInput(githubEvent()));
    const reviewed = applyGithubEvent(
      emptyInput(
        githubEvent({
          eventType: "pull_request_review.submitted",
          actorType: "human",
          actorLogin: "ada",
          timestamp: T0 + 1_000,
          metadata: {
            repository: "acme/api",
            pr: { number: 7 },
            review: { state: "approved", user: { login: "ada", type: "User" } },
          },
        }),
        opened.record,
      ),
    );
    expect(reviewed.record?.firstHumanApprovalAt).toBe(T0 + 1_000);
    expect(reviewed.record?.humanReviewCount).toBe(1);

    const merged = applyGithubEvent(
      emptyInput(
        githubEvent({
          eventType: "pull_request.closed",
          timestamp: T0 + 2_000,
          metadata: {
            repository: "acme/api",
            pr: { number: 7, merged: true, mergeCommitSha: "deadbeef", base: "main" },
          },
        }),
        reviewed.record,
      ),
    );
    expect(merged.record?.mergedAt).toBe(T0 + 2_000);
    expect(merged.raisedUnreviewedMerge).toBe(false);
  });

  it("alerts when an AI PR is merged with no human approval", () => {
    const opened = applyGithubEvent(emptyInput(githubEvent()));
    const merged = applyGithubEvent(
      emptyInput(
        githubEvent({
          eventType: "pull_request.closed",
          timestamp: T0 + 2_000,
          metadata: {
            repository: "acme/api",
            pr: { number: 7, merged: true, mergeCommitSha: "deadbeef", base: "main" },
          },
        }),
        opened.record,
      ),
    );
    expect(merged.raisedUnreviewedMerge).toBe(true);
  });

  it("does not count a review by the PR author or by an AI as human", () => {
    expect(
      isHumanReview({ actorLogin: "copilot-swe-agent[bot]" }, "copilot-swe-agent[bot]", "Bot", "ai_agent"),
    ).toBe(false);
    expect(isHumanReview({ actorLogin: "ada" }, "ada", "User", "human")).toBe(false);
    expect(isHumanReview({ actorLogin: "copilot-swe-agent[bot]" }, "ada", "User", "human")).toBe(true);
  });

  it("absorbs a deploy that arrived before the merge (out of order)", () => {
    const deploy = applyGithubEvent(
      emptyInput(
        githubEvent({
          eventType: "deployment_status",
          correlationId: "deadbeef",
          actorType: "automation",
          metadata: { repository: "acme/api" },
          payload: {
            repository: { full_name: "acme/api" },
            deployment: { sha: "deadbeef" },
            deployment_status: { state: "success" },
          },
        }),
      ),
    );
    expect(deploy.record?.prNumber).toBeLessThan(0);
    expect(deploy.record?.deployedAt).toBe(T0);

    const merged = applyGithubEvent({
      ...emptyInput(
        githubEvent({
          eventType: "pull_request.closed",
          metadata: {
            repository: "acme/api",
            pr: { number: 7, merged: true, mergeCommitSha: "deadbeef", base: "main" },
          },
        }),
      ),
      bySha: deploy.record,
    });
    expect(merged.record?.prNumber).toBe(7);
    expect(merged.record?.deployedAt).toBe(T0);
    // No current PR row: the SHA stub is reused (prNumber rewritten) rather
    // than copied onto a second id that would then need deleting.
    expect(merged.record?.id).toBe(deploy.record?.id);
    expect(merged.absorbId).toBeNull();
  });

  it("does not alert when review events were never subscribed", () => {
    const opened = applyGithubEvent({
      ...emptyInput(githubEvent()),
      reviewEventsSubscribed: false,
    });
    const merged = applyGithubEvent({
      ...emptyInput(
        githubEvent({
          eventType: "pull_request.closed",
          metadata: {
            repository: "acme/api",
            pr: { number: 7, merged: true, mergeCommitSha: "deadbeef", base: "main" },
          },
        }),
        opened.record,
      ),
      reviewEventsSubscribed: false,
    });
    expect(shouldAlertUnreviewed(merged.record!)).toBe(false);
    expect(merged.raisedUnreviewedMerge).toBe(false);
  });
});
