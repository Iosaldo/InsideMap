import { asRecord, readNumber, readPath, readString } from "../events/payload";
import type { CanonicalEvent } from "../events/canonical-event";
import { actorTypeOf, type ActorType } from "../events/actor";
import {
  githubChangeProcessId,
  type AiChangeRecord,
  type FollowUpFix,
} from "./ai-change";

/**
 * Folds one GitHub event into a change record.
 *
 * Pure: the caller loads the current row (if any) and persists the result.
 * Idempotent under redelivery — later timestamps win, counts only increase,
 * and a missing field is never overwritten with null once set.
 */

export interface CorrelateInput {
  event: CanonicalEvent;
  current: AiChangeRecord | null;
  bySha: AiChangeRecord | null;
  generateId: (prefix: string) => string;
  now: number;
  reviewEventsSubscribed: boolean;
}

export interface CorrelateResult {
  record: AiChangeRecord | null;
  /** When a SHA-only stub should be dropped after merging into the PR row. */
  absorbId: string | null;
  raisedUnreviewedMerge: boolean;
}

const REVERT_TITLE = /^revert\s+"/i;
const REVERT_SHA = /this reverts commit ([0-9a-f]{7,40})/i;

export function applyGithubEvent(input: CorrelateInput): CorrelateResult {
  const { event } = input;
  if (event.source !== "github") {
    return { record: null, absorbId: null, raisedUnreviewedMerge: false };
  }

  const [name] = event.eventType.split(".");
  if (name === "pull_request") return applyPullRequest(input);
  if (name === "pull_request_review") return applyReview(input);
  if (name === "push") return applyPush(input);
  if (name === "deployment_status") return applyDeploy(input);

  return { record: null, absorbId: null, raisedUnreviewedMerge: false };
}

function applyPullRequest(input: CorrelateInput): CorrelateResult {
  const pr = asRecord(input.event.metadata.pr) ?? asRecord(readPath(input.event.payload, "pull_request"));
  const repository = repositoryOf(input.event);
  const prNumber = readNumber(pr, "number") ?? Number(readString(pr, "number"));
  if (!repository || !Number.isFinite(prNumber) || prNumber <= 0) {
    return { record: null, absorbId: null, raisedUnreviewedMerge: false };
  }

  const action = input.event.eventType.split(".")[1] ?? "";
  const mergeCommitSha = readString(pr, "mergeCommitSha") ?? readString(pr, "merge_commit_sha");
  const stub = shaStub(input.bySha, mergeCommitSha);

  let record = baseRecord(input, repository, prNumber, stub);
  record = withActor(record, input.event);
  record = {
    ...record,
    baseRef: readString(pr, "base") ?? readString(pr, "base", "ref") ?? record.baseRef,
    headSha: readString(pr, "headSha") ?? readString(pr, "head", "sha") ?? record.headSha,
    mergeCommitSha: mergeCommitSha ?? record.mergeCommitSha,
    title: readString(pr, "title") ?? record.title,
    htmlUrl: readString(pr, "htmlUrl") ?? readString(pr, "html_url") ?? record.htmlUrl,
    additions: asInt(pr, "additions") ?? record.additions,
    deletions: asInt(pr, "deletions") ?? record.deletions,
    changedFiles: asInt(pr, "changedFiles") ?? asInt(pr, "changed_files") ?? record.changedFiles,
    processId: record.processId ?? githubChangeProcessId(repository),
    reviewEventsSubscribed: record.reviewEventsSubscribed || input.reviewEventsSubscribed,
  };

  if (action === "opened" || action === "reopened" || record.openedAt === null) {
    record = { ...record, openedAt: record.openedAt ?? input.event.timestamp };
  }

  const actuallyMerged =
    pr?.merged === true ||
    (typeof pr?.merged === "boolean" && pr.merged) ||
    Boolean(mergeCommitSha && action === "closed");

  let raisedUnreviewedMerge = false;
  if (action === "closed" && actuallyMerged) {
    const alreadyMerged = record.mergedAt !== null;
    record = {
      ...record,
      mergedAt: record.mergedAt ?? input.event.timestamp,
      mergedBy: readString(pr, "mergedBy") ?? readString(pr, "merged_by", "login") ?? record.mergedBy,
      mergeCommitSha: mergeCommitSha ?? record.mergeCommitSha,
    };
    if (!alreadyMerged && shouldAlertUnreviewed(record)) {
      raisedUnreviewedMerge = true;
    }
  }

  const revertOf = revertTarget(record.title, input.event.message);
  if (revertOf && record.revertedAt === null) {
    record = { ...record, revertedAt: record.mergedAt ?? input.event.timestamp };
  }

  return {
    record,
    absorbId: stub && stub.id !== record.id ? stub.id : null,
    raisedUnreviewedMerge,
  };
}

function applyReview(input: CorrelateInput): CorrelateResult {
  const pr = asRecord(input.event.metadata.pr) ?? asRecord(readPath(input.event.payload, "pull_request"));
  const review = asRecord(input.event.metadata.review) ?? asRecord(readPath(input.event.payload, "review"));
  const repository = repositoryOf(input.event);
  const prNumber = readNumber(pr, "number") ?? Number(readString(pr, "number"));
  if (!repository || !Number.isFinite(prNumber) || prNumber <= 0) {
    return { record: null, absorbId: null, raisedUnreviewedMerge: false };
  }

  let record = baseRecord(input, repository, prNumber, null);
  record = {
    ...record,
    firstReviewAt: record.firstReviewAt ?? input.event.timestamp,
    processId: record.processId ?? githubChangeProcessId(repository),
    reviewEventsSubscribed: true,
  };

  const state = (readString(review, "state") ?? "").toLowerCase();
  const reviewerLogin =
    readString(review, "user", "login") ?? input.event.actorLogin ?? null;
  const reviewerType = readString(review, "user", "type");
  const reviewerActor = actorTypeOf(input.event.actorType);

  if (state === "approved" && isHumanReview(record, reviewerLogin, reviewerType, reviewerActor)) {
    record = {
      ...record,
      firstHumanApprovalAt: record.firstHumanApprovalAt ?? input.event.timestamp,
      humanReviewCount: record.humanReviewCount + (alreadyCounted(record, input.event) ? 0 : 1),
    };
  }

  return { record, absorbId: null, raisedUnreviewedMerge: false };
}

function applyPush(input: CorrelateInput): CorrelateResult {
  const current = input.current ?? input.bySha;
  if (!current || current.mergedAt === null) {
    return { record: null, absorbId: null, raisedUnreviewedMerge: false };
  }

  const files = commitFiles(input.event.payload);
  const shas = commitShas(input.event.payload);
  if (files.length === 0 || current.changedFilePaths.length === 0) {
    return { record: current, absorbId: null, raisedUnreviewedMerge: false };
  }

  const overlap = files.some((file) => current.changedFilePaths.includes(file));
  if (!overlap) return { record: current, absorbId: null, raisedUnreviewedMerge: false };

  const mergeSha = current.mergeCommitSha;
  const additions: FollowUpFix[] = [];
  for (const sha of shas) {
    if (sha && sha !== mergeSha && !current.followUpFixes.some((fix) => fix.sha === sha)) {
      additions.push({ at: input.event.timestamp, sha });
    }
  }
  if (additions.length === 0) return { record: current, absorbId: null, raisedUnreviewedMerge: false };

  return {
    record: { ...current, followUpFixes: [...current.followUpFixes, ...additions], updatedAt: input.now },
    absorbId: null,
    raisedUnreviewedMerge: false,
  };
}

function applyDeploy(input: CorrelateInput): CorrelateResult {
  const sha =
    readString(input.event.payload, "deployment", "sha") ??
    readString(input.event.payload, "deployment_status", "deployment", "sha") ??
    input.event.correlationId;
  const repository = repositoryOf(input.event);
  if (!sha || !repository) {
    return { record: null, absorbId: null, raisedUnreviewedMerge: false };
  }

  const outcome =
    readString(input.event.payload, "deployment_status", "state") ??
    readString(input.event.payload, "state") ??
    input.event.outcome;

  const existing = input.current ?? input.bySha;
  if (existing) {
    return {
      record: {
        ...existing,
        deployedAt: existing.deployedAt ?? input.event.timestamp,
        deployOutcome: existing.deployOutcome ?? outcome,
        mergeCommitSha: existing.mergeCommitSha ?? sha,
        processId: existing.processId ?? githubChangeProcessId(repository),
        updatedAt: input.now,
      },
      absorbId: null,
      raisedUnreviewedMerge: false,
    };
  }

  // Deploy arrived before the PR. Park it against a SHA-derived placeholder
  // so the later merge can absorb it.
  const placeholder = shaPlaceholder(sha);
  const record = baseRecord(
    { ...input, current: null },
    repository,
    placeholder,
    null,
  );
  return {
    record: {
      ...record,
      mergeCommitSha: sha,
      headSha: sha,
      deployedAt: input.event.timestamp,
      deployOutcome: outcome,
      processId: githubChangeProcessId(repository),
    },
    absorbId: null,
    raisedUnreviewedMerge: false,
  };
}

function baseRecord(
  input: CorrelateInput,
  repository: string,
  prNumber: number,
  stub: AiChangeRecord | null,
): AiChangeRecord {
  const seed = input.current ?? stub;
  if (seed) {
    return {
      ...seed,
      prNumber: seed.prNumber > 0 ? seed.prNumber : prNumber,
      repository,
      updatedAt: input.now,
      reviewEventsSubscribed: seed.reviewEventsSubscribed || input.reviewEventsSubscribed,
    };
  }
  return {
    id: input.generateId("aic"),
    organizationId: input.event.organizationId,
    source: "github",
    repository,
    prNumber,
    actorType: "unknown",
    actorLogin: null,
    aiAgentVendor: null,
    aiAgentSessionId: null,
    baseRef: null,
    headSha: null,
    mergeCommitSha: null,
    openedAt: null,
    firstReviewAt: null,
    firstHumanApprovalAt: null,
    humanReviewCount: 0,
    mergedAt: null,
    mergedBy: null,
    deployedAt: stub?.deployedAt ?? null,
    deployOutcome: stub?.deployOutcome ?? null,
    revertedAt: null,
    revertOfId: null,
    linkedSignalIds: [],
    additions: null,
    deletions: null,
    changedFiles: null,
    changedFilePaths: [],
    followUpFixes: [],
    processId: githubChangeProcessId(repository),
    reviewEventsSubscribed: input.reviewEventsSubscribed,
    title: null,
    htmlUrl: null,
    createdAt: input.now,
    updatedAt: input.now,
  };
}

function withActor(record: AiChangeRecord, event: CanonicalEvent): AiChangeRecord {
  const next = actorTypeOf(event.actorType);
  // An AI classification wins over a later human sender (the merger). Unknown
  // never overwrites a known type.
  const actorType: ActorType =
    record.actorType === "ai_agent" || next === "unknown"
      ? record.actorType === "unknown"
        ? next
        : record.actorType
      : next === "ai_agent"
        ? "ai_agent"
        : record.actorType === "unknown"
          ? next
          : record.actorType;

  return {
    ...record,
    actorType,
    actorLogin: record.actorLogin ?? event.actorLogin ?? null,
    aiAgentVendor: record.aiAgentVendor ?? event.ai?.agentVendor ?? null,
    aiAgentSessionId: record.aiAgentSessionId ?? event.ai?.agentSessionId ?? null,
  };
}

export function isHumanReview(
  record: Pick<AiChangeRecord, "actorLogin">,
  reviewerLogin: string | null,
  reviewerType: string | null,
  reviewerActor: ActorType,
): boolean {
  if (reviewerActor === "ai_agent" || reviewerActor === "automation") return false;
  if (reviewerType === "Bot") return false;
  if (!reviewerLogin) return false;
  if (record.actorLogin && reviewerLogin.toLowerCase() === record.actorLogin.toLowerCase()) {
    return false;
  }
  return reviewerActor === "human";
}

export function shouldAlertUnreviewed(record: AiChangeRecord): boolean {
  if (record.actorType !== "ai_agent") return false;
  if (record.mergedAt === null) return false;
  if (record.firstHumanApprovalAt !== null) return false;
  // Without pull_request_review on the hook we cannot tell absence from
  // "never subscribed", and alerting would be a false positive.
  if (!record.reviewEventsSubscribed) return false;
  return true;
}

function alreadyCounted(record: AiChangeRecord, event: CanonicalEvent): boolean {
  // Redelivery of the same review must not inflate the count. The first
  // approval timestamp matching this event is the cheap signal.
  return record.firstHumanApprovalAt === event.timestamp && record.humanReviewCount > 0;
}

function repositoryOf(event: CanonicalEvent): string | null {
  const fromMeta = event.metadata.repository;
  if (typeof fromMeta === "string" && fromMeta.includes("/")) return fromMeta;
  return readString(event.payload, "repository", "full_name");
}

function shaStub(candidate: AiChangeRecord | null, sha: string | null): AiChangeRecord | null {
  if (!candidate || !sha) return null;
  if (candidate.mergeCommitSha === sha && candidate.prNumber < 0) return candidate;
  return null;
}

function shaPlaceholder(sha: string): number {
  const hex = sha.replace(/[^0-9a-f]/gi, "").slice(0, 7);
  const parsed = Number.parseInt(hex, 16);
  return Number.isFinite(parsed) && parsed > 0 ? -parsed : -1;
}

function asInt(source: Record<string, unknown> | null, key: string): number | null {
  if (!source) return null;
  const value = source[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function commitFiles(payload: Record<string, unknown>): string[] {
  const files = new Set<string>();
  const commits = payload.commits;
  if (!Array.isArray(commits)) return [];
  for (const commit of commits) {
    const record = asRecord(commit);
    if (!record) continue;
    for (const key of ["added", "removed", "modified"] as const) {
      const list = record[key];
      if (!Array.isArray(list)) continue;
      for (const file of list) if (typeof file === "string") files.add(file);
    }
  }
  return [...files];
}

function commitShas(payload: Record<string, unknown>): string[] {
  const commits = payload.commits;
  if (!Array.isArray(commits)) return [];
  const shas: string[] = [];
  for (const commit of commits) {
    const sha = readString(commit, "id") ?? readString(commit, "sha");
    if (sha) shas.push(sha);
  }
  return shas;
}

function revertTarget(title: string | null, message: string): string | null {
  if (title && REVERT_TITLE.test(title)) return title;
  const match = REVERT_SHA.exec(message);
  return match?.[1] ?? null;
}
