export type ActorType = "human" | "ai_agent" | "automation" | "unknown";

export interface AiChangeRecord {
  id: string;
  organizationId: string;
  source: string;
  repository: string;
  prNumber: number;
  actorType: ActorType;
  actorLogin: string | null;
  aiAgentVendor: string | null;
  aiAgentSessionId: string | null;
  baseRef: string | null;
  headSha: string | null;
  mergeCommitSha: string | null;
  openedAt: number | null;
  firstReviewAt: number | null;
  firstHumanApprovalAt: number | null;
  humanReviewCount: number;
  mergedAt: number | null;
  mergedBy: string | null;
  deployedAt: number | null;
  deployOutcome: string | null;
  revertedAt: number | null;
  processId: string | null;
  title: string | null;
  htmlUrl: string | null;
}

export interface AiChangeChainStep {
  kind: "pr" | "review" | "merge" | "deploy" | "revert";
  at: number | null;
  actorType: ActorType | null;
  actorLogin: string | null;
  status: "done" | "missing" | "alert";
  detail: string;
}

export interface AiChangeChain {
  change: AiChangeRecord;
  steps: AiChangeChainStep[];
}

export interface ActorCounts {
  human: number;
  ai_agent: number;
  automation: number;
  unknown: number;
  classified: number;
  total: number;
}

export interface StepBreakdown {
  step: "commit" | "pr" | "review" | "merge" | "deploy";
  counts: ActorCounts;
  aiPct: number | null;
  humanPct: number | null;
  automationPct: number | null;
}

export interface ReworkSegment {
  actorType: ActorType;
  merged: number;
  reverted: number;
  followUpFixes: number;
  rate: number | null;
}

export interface AiImpactSnapshot {
  window: { from: number; to: number; reworkWindowDays: number };
  coverage: {
    classified: number;
    unknown: number;
    total: number;
    classifiedPct: number | null;
  };
  steps: StepBreakdown[];
  rework: {
    ai_agent: ReworkSegment | null;
    human: ReworkSegment | null;
    unknown: ReworkSegment;
    comparisonHidden: boolean;
    minSample: number;
  };
}
