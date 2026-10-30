import type { ActorType } from "../events/actor";

/**
 * One GitHub pull request as a change, after the worker has folded related
 * webhooks into a single row.
 */

export interface FollowUpFix {
  at: number;
  sha: string;
}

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
  revertOfId: string | null;
  linkedSignalIds: string[];
  additions: number | null;
  deletions: number | null;
  changedFiles: number | null;
  changedFilePaths: string[];
  followUpFixes: FollowUpFix[];
  processId: string | null;
  reviewEventsSubscribed: boolean;
  title: string | null;
  htmlUrl: string | null;
  createdAt: number;
  updatedAt: number;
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

export const DEFAULT_BRANCHES = new Set(["main", "master", "trunk"]);

export function isDefaultBranch(ref: string | null | undefined): boolean {
  if (!ref) return false;
  return DEFAULT_BRANCHES.has(ref.replace(/^refs\/heads\//, ""));
}

export function githubChangeProcessId(repository: string): string {
  return `github-${slug(repository)}-ci`;
}

function slug(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
