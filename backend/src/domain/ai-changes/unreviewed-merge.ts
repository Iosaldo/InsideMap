import { scoreRisk, severityWeight } from "../detection/scoring";
import type { Signal } from "../signals/signal";
import { isDefaultBranch, type AiChangeRecord } from "./ai-change";
import { shouldAlertUnreviewed } from "./correlator";

/**
 * Rule: an AI-authored PR was merged with no approving human review.
 *
 * A review by the PR author or by another agent does not count. The rule stays
 * silent when the integration has not subscribed to `pull_request_review`,
 * because that silence is indistinguishable from "there was no review".
 */

export const UNREVIEWED_MERGE_DETECTOR = "ai-unreviewed-merge";

export function unreviewedMergeFingerprint(record: AiChangeRecord): string {
  return `${UNREVIEWED_MERGE_DETECTOR}:${record.repository}#${record.prNumber}`;
}

export function evaluateUnreviewedMerge(record: AiChangeRecord): "finding" | "none" {
  return shouldAlertUnreviewed(record) ? "finding" : "none";
}

export function toUnreviewedMergeSignal(
  record: AiChangeRecord,
  ids: { generate: (prefix: string) => string },
  now: number,
  existing?: Signal | null,
): Signal {
  const defaultBranch = isDefaultBranch(record.baseRef);
  const severity = defaultBranch ? "high" : "medium";
  const fingerprint = unreviewedMergeFingerprint(record);
  const evidenceId = existing?.evidence[0]?.id ?? ids.generate("ev");
  const hypothesisId = existing?.hypotheses[0]?.id ?? ids.generate("hyp");
  const risk = scoreRisk({
    severity: severityWeight(severity),
    confidence: 0.9,
    persistence: 1,
    businessImpact: defaultBranch ? 0.8 : 0.5,
  });

  return {
    id: existing?.id ?? ids.generate("sig"),
    organizationId: record.organizationId,
    title: `AI pull request merged without human review`,
    category: "failure-risk",
    severity,
    state: existing?.state === "muted" ? "muted" : (existing?.state ?? "active"),
    confidence: 0.9,
    detectedAt: existing?.detectedAt ?? now,
    lastSeenAt: now,
    durationMinutes: existing ? Math.round((now - existing.detectedAt) / 60_000) : 0,
    processId: record.processId,
    processName: record.repository,
    summary:
      `${record.repository}#${record.prNumber} was opened by ${record.actorLogin ?? "an AI agent"}` +
      ` and merged into ${record.baseRef ?? "the base branch"} without an approving human review.`,
    evidence: [
      {
        id: evidenceId,
        statement: "No human approval was recorded before merge.",
        measurement: `humanReviewCount=${record.humanReviewCount}; firstHumanApprovalAt=null`,
        observedAt: record.mergedAt ?? now,
        source: record.repository,
        metric: "human-review-count",
        value: record.humanReviewCount,
        baseline: 1,
        deviation: -1,
      },
    ],
    hypotheses: [
      {
        id: hypothesisId,
        statement: "The pull request was merged with auto-merge or by the person who started the agent.",
        likelihood: 0.6,
        supportingEvidenceIds: [evidenceId],
        contradictingEvidenceIds: [],
        verificationStep: "Open the GitHub pull request and confirm there is no independent approving review.",
      },
    ],
    potentialImpact: { amount: 0, currency: "EUR" },
    impactStatement:
      "An AI-authored change reached the default branch without a second pair of eyes, which DORA and NIS2 treat as a change-management gap.",
    affectedDependencies: [record.repository],
    relatedEventIds: [],
    relatedSignalIds: [],
    recommendationIds: [],
    detector: UNREVIEWED_MERGE_DETECTOR,
    recurrence: (existing?.recurrence ?? 0) + (existing ? 0 : 0),
    risk,
    fingerprint,
  };
}
