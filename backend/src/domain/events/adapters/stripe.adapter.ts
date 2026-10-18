import { coerceTimestamp, readNumber, readString, redactSensitive } from "../payload";
import {
  buildNormalizedEvent,
  inferOutcome,
  NormalizationError,
  type RawEventInput,
  type SourceAdapter,
} from "./source-adapter";
import type { NormalizedEvent } from "../canonical-event";

/**
 * Stripe.
 *
 * Envelope: `{ id: "evt_…", type: "payment_intent.succeeded", created: <seconds>,
 * data: { object: { … } } }`. The interesting entity is always `data.object`,
 * and `type` is dotted with the outcome as its final segment.
 */
export class StripeAdapter implements SourceAdapter {
  readonly source = "stripe";

  normalize({ body }: RawEventInput): NormalizedEvent {
    const sourceEventId = readString(body, "id");
    const eventType = readString(body, "type");

    if (!sourceEventId || !eventType) {
      throw new NormalizationError(
        "Stripe events require `id` and `type`",
        "stripe.missing_envelope_fields",
      );
    }

    const timestamp = coerceTimestamp(readNumber(body, "created"));
    if (timestamp === null) {
      throw new NormalizationError(
        "Stripe event `created` is missing or not a Unix timestamp",
        "stripe.invalid_timestamp",
      );
    }

    // The final dotted segment carries the outcome: `payment_intent.payment_failed`.
    const terminalSegment = eventType.split(".").pop() ?? eventType;
    const objectStatus = readString(body, "data", "object", "status");
    const outcome = inferOutcome([terminalSegment, objectStatus]);

    return buildNormalizedEvent({
      sourceEventId,
      source: this.source,
      eventType,
      timestamp,
      entityType: readString(body, "data", "object", "object"),
      entityId: readString(body, "data", "object", "id"),
      // Stripe has no correlation concept; the charged entity is the closest
      // thing to a unit of work, so downstream correlation keys off it.
      correlationId:
        readString(body, "data", "object", "payment_intent") ??
        readString(body, "data", "object", "id"),
      outcome,
      message:
        readString(body, "data", "object", "failure_message") ??
        readString(body, "data", "object", "description") ??
        eventType,
      // Amount, status and ids stay. Customer email/address are SENSITIVE and
      // dropped unless a later org setting opts them in.
      payload: redactSensitive(body) as Record<string, unknown>,
      metadata: {
        livemode: readString(body, "livemode") ?? undefined,
        apiVersion: readString(body, "api_version") ?? undefined,
        // Stripe counts its own retries; a high value is itself a health signal.
        pendingWebhooks: readNumber(body, "pending_webhooks") ?? undefined,
      },
    });
  }
}
