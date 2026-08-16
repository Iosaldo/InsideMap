import { coerceTimestamp, readIdentifier, readPath, readString, redactSensitive } from "../payload";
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

    return buildNormalizedEvent({
      sourceEventId: deliveryId,
      source: this.source,
      eventType: action ? `${eventName}.${action}` : eventName,
      timestamp,
      entityType: eventName,
      // GitHub sends numeric ids; `readIdentifier` accepts either representation.
      entityId:
        readIdentifier(body, "workflow_run", "id") ??
        readIdentifier(body, "check_run", "id") ??
        readString(body, "repository", "full_name"),
      correlationId:
        readString(body, "workflow_run", "head_sha") ?? readString(body, "after"),
      outcome: inferOutcome([conclusion, action], "success"),
      durationMs:
        startedAt !== null && completedAt !== null && completedAt >= startedAt
          ? completedAt - startedAt
          : null,
      message:
        readString(body, "workflow_run", "name") ??
        readString(body, "head_commit", "message") ??
        `${eventName}${action ? `.${action}` : ""}`,
      payload: redactSensitive(body) as Record<string, unknown>,
      metadata: {
        repository: readString(body, "repository", "full_name") ?? undefined,
        hookId: headers["x-github-hook-id"] ?? undefined,
        timestampSource: reportedTimestamp === null ? "delivery-time" : "payload",
      },
    });
  }
}
