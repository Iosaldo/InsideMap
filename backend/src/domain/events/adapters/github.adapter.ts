import {
  asRecord,
  coerceTimestamp,
  readIdentifier,
  readPath,
  readString,
  redactSensitive,
} from "../payload";
import {
  isGitHubLifecycleEvent,
  readGitHubRef,
} from "./github-ref";
import {
  buildNormalizedEvent,
  inferOutcome,
  NormalizationError,
  type RawEventInput,
  type SourceAdapter,
} from "./source-adapter";
import type { NormalizedEvent } from "../canonical-event";
import { classifyGithubActor, readFlag } from "./github.ai-actor";

/**
 * GitHub.
 *
 * Identity lives in headers, not the body: `X-GitHub-Event` names the event and
 * `X-GitHub-Delivery` is the unique delivery id that makes redelivery (which the
 * UI offers as a button) idempotent for us.
 *
 * Branch and tag live on `metadata.ref` (name only) plus `refType`, not buried
 * in the payload, so the console can label and filter without re-parsing GitHub.
 */
export class GitHubAdapter implements SourceAdapter {
  readonly source = "github";

  normalize({ body, headers }: RawEventInput): NormalizedEvent {
    const deliveryId = headers["x-github-delivery"]?.trim();
    const eventName = headers["x-github-event"]?.trim();

    if (!deliveryId || !eventName) {
      throw new NormalizationError(
        "GitHub events require `X-GitHub-Event` and `X-GitHub-Delivery` headers",
        "github.missing_headers",
      );
    }

    const action = readString(body, "action");
    // `workflow_run` and `check_run` report how the work ended; other events do not.
    const conclusion =
      readString(body, "workflow_run", "conclusion") ??
      readString(body, "check_run", "conclusion") ??
      readString(body, "deployment_status", "state");

    const githubRef = readGitHubRef(body, eventName);
    const lifecycle = isGitHubLifecycleEvent(eventName);
    const defaultBranch = readString(body, "repository", "default_branch");

    // Most GitHub events carry no event time at all (a `star` has nothing to
    // date). Delivery time is then the only honest answer, and the substitution
    // is recorded so nobody later mistakes it for a source-reported timestamp.
    const reportedTimestamp =
      coerceTimestamp(readPath(body, "workflow_run", "updated_at")) ??
      coerceTimestamp(readPath(body, "head_commit", "timestamp")) ??
      coerceTimestamp(readPath(body, "repository", "pushed_at"));
    const timestamp = reportedTimestamp ?? Date.now();

    const startedAt = coerceTimestamp(readPath(body, "workflow_run", "run_started_at"));
    const completedAt = coerceTimestamp(readPath(body, "workflow_run", "updated_at"));
    const actor = classifyGithubActor(body);
    const repository = readString(body, "repository", "full_name");

    const eventType = lifecycle && githubRef
      ? `${eventName}.${githubRef.refType}`
      : action
        ? `${eventName}.${action}`
        : eventName;

    const entityType = lifecycle && githubRef ? githubRef.refType : eventName;
    const entityId = lifecycle && githubRef
      ? githubRef.ref
      : (readIdentifier(body, "pull_request", "id") ??
        readIdentifier(body, "workflow_run", "id") ??
        readIdentifier(body, "check_run", "id") ??
        readIdentifier(body, "deployment", "id") ??
        repository);

    const message = lifecycle && githubRef
      ? `${githubRef.refType === "tag" ? "Tag" : "Branch"} ${githubRef.ref} ${eventName === "delete" ? "deleted" : "created"}`
      : (readString(body, "workflow_run", "name") ??
        readString(body, "head_commit", "message") ??
        readString(body, "pull_request", "title") ??
        `${eventName}${action ? `.${action}` : ""}`);

    return buildNormalizedEvent({
      sourceEventId: deliveryId,
      source: this.source,
      eventType,
      timestamp,
      entityType,
      // GitHub sends numeric ids; `readIdentifier` accepts either representation.
      entityId,
      correlationId:
        readString(body, "pull_request", "merge_commit_sha") ??
        readString(body, "pull_request", "head", "sha") ??
        readString(body, "deployment", "sha") ??
        readString(body, "workflow_run", "head_sha") ??
        readString(body, "after"),
      // Create and delete are lifecycle, not a job that passed. Inferring from
      // the event name would match `created` as success, which they are not.
      outcome: lifecycle ? "neutral" : inferOutcome([conclusion, action], "success"),
      durationMs:
        startedAt !== null && completedAt !== null && completedAt >= startedAt
          ? completedAt - startedAt
          : null,
      message,
      payload: redactSensitive(body) as Record<string, unknown>,
      actorType: actor.actorType,
      actorLogin: actor.actorLogin,
      ai: actor.ai,
      metadata: {
        repository: repository ?? undefined,
        hookId: headers["x-github-hook-id"] ?? undefined,
        timestampSource: reportedTimestamp === null ? "delivery-time" : "payload",
        ...(githubRef
          ? {
              ref: githubRef.ref,
              refType: githubRef.refType,
              ...(githubRef.baseRef ? { baseRef: githubRef.baseRef } : {}),
            }
          : {}),
        ...(defaultBranch ? { defaultBranch } : {}),
        actor: actor.actorLogin
          ? { login: actor.actorLogin, type: actor.actorKind }
          : undefined,
        pr: pullRequestMetadata(body),
        review: reviewMetadata(body),
        ai: actor.ai
          ? {
              detection_rules: actor.ai.detectionRules,
              agent_vendor: actor.ai.agentVendor,
              agent_session_id: actor.ai.agentSessionId,
              actor_is_agent: actor.ai.actorIsAgent,
            }
          : undefined,
      },
    });
  }
}

function pullRequestMetadata(body: unknown): Record<string, unknown> | undefined {
  const pr = asRecord(readPath(body, "pull_request"));
  if (pr === null) return undefined;
  const number = readIdentifier(pr, "number");
  if (number === null) return undefined;
  return {
    number: Number(number),
    merged: readFlag(pr, "merged"),
    mergedBy: readString(pr, "merged_by", "login"),
    base: readString(pr, "base", "ref"),
    headSha: readString(pr, "head", "sha"),
    mergeCommitSha: readString(pr, "merge_commit_sha"),
    title: readString(pr, "title"),
    htmlUrl: readString(pr, "html_url"),
    additions: typeof pr.additions === "number" ? pr.additions : null,
    deletions: typeof pr.deletions === "number" ? pr.deletions : null,
    changedFiles: typeof pr.changed_files === "number" ? pr.changed_files : null,
    defaultBranch: readString(body, "repository", "default_branch"),
  };
}

function reviewMetadata(body: unknown): Record<string, unknown> | undefined {
  const review = asRecord(readPath(body, "review"));
  if (review === null) return undefined;
  return {
    state: readString(review, "state"),
    user: {
      login: readString(review, "user", "login"),
      type: readString(review, "user", "type"),
    },
  };
}
