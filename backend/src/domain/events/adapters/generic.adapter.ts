import { z } from "zod";

import { coerceTimestamp, redactSensitive } from "../payload";
import {
  buildNormalizedEvent,
  NormalizationError,
  severityForOutcome,
  type RawEventInput,
  type SourceAdapter,
} from "./source-adapter";
import type { NormalizedEvent } from "../canonical-event";

/**
 * The first-party ingestion contract.
 *
 * Unlike the vendor adapters — which must accept whatever the vendor decides to
 * send — this is InsightOS's own published envelope. It is therefore validated
 * strictly and rejects unknown top-level keys, so that a client with a typo in a
 * field name is told immediately instead of silently losing data.
 */

const IDENTIFIER = z.string().trim().min(1).max(512);

export const genericEventSchema = z
  .object({
    source: IDENTIFIER,
    eventType: IDENTIFIER,
    /** Accepts ISO-8601, epoch seconds, or epoch milliseconds. */
    timestamp: z.union([z.string(), z.number()]),
    sourceEventId: IDENTIFIER.optional(),
    entityType: IDENTIFIER.nullish(),
    entityId: IDENTIFIER.nullish(),
    correlationId: IDENTIFIER.nullish(),
    outcome: z.enum(["success", "failure", "retry", "timeout", "degraded"]).default("success"),
    severity: z.enum(["info", "notice", "warning", "error"]).optional(),
    durationMs: z.number().finite().nonnegative().max(86_400_000).nullish(),
    message: z.string().max(2048).optional(),
    payload: z.record(z.string(), z.unknown()).default({}),
    metadata: z.record(z.string(), z.unknown()).default({}),
  })
  .strict();

export type GenericEventInput = z.infer<typeof genericEventSchema>;

export class GenericWebhookAdapter implements SourceAdapter {
  readonly source = "generic";

  normalize({ body }: RawEventInput): NormalizedEvent {
    const parsed = genericEventSchema.safeParse(body);

    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
        .join("; ");
      throw new NormalizationError(
        `Event does not match the InsightOS event schema — ${detail}`,
        "generic.schema_violation",
      );
    }

    const input = parsed.data;
    const timestamp = coerceTimestamp(input.timestamp);

    if (timestamp === null) {
      throw new NormalizationError(
        "`timestamp` must be ISO-8601, epoch seconds, or epoch milliseconds",
        "generic.invalid_timestamp",
      );
    }

    return buildNormalizedEvent({
      // Falling back to an empty id is intentional: it routes this event to the
      // content-digest idempotency basis rather than fabricating an identifier.
      sourceEventId: input.sourceEventId ?? "",
      // The declared source names the *system*; this adapter is only the parser.
      source: input.source.toLowerCase(),
      eventType: input.eventType,
      timestamp,
      entityType: input.entityType ?? null,
      entityId: input.entityId ?? null,
      correlationId: input.correlationId ?? null,
      outcome: input.outcome,
      severity: input.severity ?? severityForOutcome(input.outcome),
      durationMs: input.durationMs ?? null,
      message: input.message ?? input.eventType,
      payload: redactSensitive(input.payload) as Record<string, unknown>,
      metadata: input.metadata,
    });
  }
}
