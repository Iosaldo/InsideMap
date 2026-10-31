import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ChangeChainPanel } from "./change-chain-panel";
import type { AiChangeChain, AiChangeRecord } from "@/types/ai-change";

const change: AiChangeRecord = {
  id: "aic_1",
  organizationId: "org",
  source: "github",
  repository: "acme/api",
  prNumber: 7,
  actorType: "ai_agent",
  actorLogin: "copilot-swe-agent[bot]",
  aiAgentVendor: "github_copilot",
  aiAgentSessionId: null,
  baseRef: "main",
  headSha: "abc",
  mergeCommitSha: "def",
  openedAt: Date.UTC(2026, 6, 15, 10, 0, 0),
  firstReviewAt: null,
  firstHumanApprovalAt: null,
  humanReviewCount: 0,
  mergedAt: Date.UTC(2026, 6, 15, 11, 0, 0),
  mergedBy: "ada",
  deployedAt: Date.UTC(2026, 6, 15, 12, 0, 0),
  deployOutcome: "success",
  revertedAt: null,
  processId: "github-acme-api-ci",
  title: "Add login",
  htmlUrl: "https://github.com/acme/api/pull/7",
};

const chain: AiChangeChain = {
  change,
  steps: [
    {
      kind: "pr",
      at: change.openedAt,
      actorType: "ai_agent",
      actorLogin: change.actorLogin,
      status: "done",
      detail: "Add login",
    },
    {
      kind: "review",
      at: null,
      actorType: null,
      actorLogin: null,
      status: "alert",
      detail: "merged without human review",
    },
    {
      kind: "merge",
      at: change.mergedAt,
      actorType: null,
      actorLogin: "ada",
      status: "done",
      detail: "merged by ada",
    },
    {
      kind: "deploy",
      at: change.deployedAt,
      actorType: null,
      actorLogin: null,
      status: "done",
      detail: "success",
    },
  ],
};

describe("ChangeChainPanel", () => {
  it("renders PR → review → merge → deploy with the unreviewed alert", () => {
    render(
      <ChangeChainPanel
        changes={[change]}
        chain={chain}
        selectedId={change.id}
        onSelect={vi.fn()}
      />,
    );

    expect(screen.getByText("acme/api#7")).toBeInTheDocument();
    expect(screen.getByText("merged without human review")).toBeInTheDocument();
    expect(screen.getByText("Open on GitHub")).toHaveAttribute(
      "href",
      "https://github.com/acme/api/pull/7",
    );
    expect(screen.getByText("Europe/Lisbon")).toBeInTheDocument();
  });

  it("says unknown is not zero when nothing has been classified", () => {
    render(<ChangeChainPanel changes={[]} chain={undefined} selectedId={null} onSelect={vi.fn()} />);
    expect(screen.getByText(/Unknown is not zero/i)).toBeInTheDocument();
  });
});
