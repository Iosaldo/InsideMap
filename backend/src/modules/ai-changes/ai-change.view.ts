import type { AiChangeChain, AiChangeChainStep, AiChangeRecord } from "../../domain/ai-changes/ai-change";

export function chainOf(record: AiChangeRecord): AiChangeChain {
  const steps: AiChangeChainStep[] = [
    {
      kind: "pr",
      at: record.openedAt,
      actorType: record.actorType,
      actorLogin: record.actorLogin,
      status: record.openedAt ? "done" : "missing",
      detail: record.title ?? `PR #${record.prNumber}`,
    },
    {
      kind: "review",
      at: record.firstHumanApprovalAt ?? record.firstReviewAt,
      actorType: record.firstHumanApprovalAt ? "human" : null,
      actorLogin: null,
      status: reviewStatus(record),
      detail: reviewDetail(record),
    },
    {
      kind: "merge",
      at: record.mergedAt,
      actorType: null,
      actorLogin: record.mergedBy,
      status: record.mergedAt ? "done" : "missing",
      detail: record.mergedBy ? `merged by ${record.mergedBy}` : "not merged",
    },
    {
      kind: "deploy",
      at: record.deployedAt,
      actorType: null,
      actorLogin: null,
      status: record.deployedAt ? "done" : "missing",
      detail: record.deployOutcome ?? "deploy unknown",
    },
  ];

  if (record.revertedAt !== null) {
    steps.push({
      kind: "revert",
      at: record.revertedAt,
      actorType: null,
      actorLogin: null,
      status: "alert",
      detail: "reverted",
    });
  }

  return { change: record, steps };
}

function reviewStatus(record: AiChangeRecord): AiChangeChainStep["status"] {
  if (record.firstHumanApprovalAt !== null) return "done";
  if (record.mergedAt !== null && record.actorType === "ai_agent") return "alert";
  if (record.firstReviewAt !== null) return "missing";
  return "missing";
}

function reviewDetail(record: AiChangeRecord): string {
  if (record.firstHumanApprovalAt !== null) {
    return `${record.humanReviewCount} human approval${record.humanReviewCount === 1 ? "" : "s"}`;
  }
  if (record.mergedAt !== null && record.actorType === "ai_agent") {
    return "merged without human review";
  }
  if (record.firstReviewAt !== null) return "reviewed, no human approval";
  return "no review yet";
}
