import { coerceTimestamp, readIdentifier, readPath, readString, redactSensitive } from "../payload";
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

    const eventType = lifecycle && githubRef
      ? `${eventName}.${githubRef.refType}`
      : action
        ? `${eventName}.${action}`
        : eventName;

    const entityType = lifecycle && githubRef ? githubRef.refType : eventName;
    const entityId = lifecycle && githubRef
      ? githubRef.ref
      : (readIdentifier(body, "workflow_run", "id") ??
        readIdentifier(body, "check_run", "id") ??
        readString(body, "repository", "full_name"));

    const message = lifecycle && githubRef
      ? `${githubRef.refType === "tag" ? "Tag" : "Branch"} ${githubRef.ref} ${eventName === "delete" ? "deleted" : "created"}`
      : (readString(body, "workflow_run", "name") ??
        readString(body, "head_commit", "message") ??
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
        readString(body, "workflow_run", "head_sha") ?? readString(body, "after"),
      // Create and delete are lifecycle, not a job that passed. Inferring from
      // the event name would match `created` as success, which they are not.
      outcome: lifecycle ? "neutral" : inferOutcome([conclusion, action], "success"),
      durationMs:
        startedAt !== null && completedAt !== null && completedAt >= startedAt
          ? completedAt - startedAt
          : null,
      message,
      payload: redactSensitive(body) as Record<string, unknown>,
      metadata: {
        repository: readString(body, "repository", "full_name") ?? undefined,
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
      },
    });
  }
}
