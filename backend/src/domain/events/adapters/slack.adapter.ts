import { coerceTimestamp, omitSlackMessageText, readPath, readString, redactSensitive } from "../payload";
import {
  buildNormalizedEvent,
  inferOutcome,
  NormalizationError,
  type RawEventInput,
  type SourceAdapter,
} from "./source-adapter";
import type { NormalizedEvent } from "../canonical-event";

/**
 * Slack (Events API).
 *
 * Envelope: `{ type: "event_callback", event_id: "Ev…", event_time: <seconds>,
 * event: { type, ts, channel, … } }`. Slack's `ts` doubles as a message
 * identifier and a seconds-with-microseconds timestamp.
 */
export class SlackAdapter implements SourceAdapter {
  readonly source = "slack";

  normalize({ body }: RawEventInput): NormalizedEvent {
    const envelopeType = readString(body, "type");

    // `url_verification` is a handshake, not an operational event. Rejecting it
    // here keeps handshake traffic out of the event store; the transport layer
    // answers the challenge.
    if (envelopeType === "url_verification") {
      throw new NormalizationError(
        "Slack URL verification handshake is not an operational event",
        "slack.handshake",
      );
    }

    const sourceEventId = readString(body, "event_id");
    const innerType = readString(body, "event", "type");

    if (!sourceEventId || !innerType) {
      throw new NormalizationError(
        "Slack events require `event_id` and `event.type`",
        "slack.missing_envelope_fields",
      );
    }

    const timestamp =
      coerceTimestamp(readPath(body, "event", "ts")) ??
      coerceTimestamp(readPath(body, "event_time"));

    if (timestamp === null) {
      throw new NormalizationError(
        "Slack event carries neither `event.ts` nor `event_time`",
        "slack.invalid_timestamp",
      );
    }

    const subtype = readString(body, "event", "subtype");

    return buildNormalizedEvent({
      sourceEventId,
      source: this.source,
      eventType: subtype ? `${innerType}.${subtype}` : innerType,
      timestamp,
      entityType: "slack_event",
      entityId: readString(body, "event", "channel") ?? readString(body, "team_id"),
      // Slack threads are the natural unit of work: a thread root ties replies
      // together the way a correlation id ties service calls together.
      correlationId:
        readString(body, "event", "thread_ts") ?? readString(body, "event", "ts"),
      outcome: inferOutcome([subtype, innerType]),
      // Message bodies are SENSITIVE and off by default. The operational event
      // is the channel and type; the words stay with Slack until a connector
      // setting opts them in.
      message: innerType,
      payload: omitSlackMessageText(redactSensitive(body)) as Record<string, unknown>,
      metadata: {
        teamId: readString(body, "team_id") ?? undefined,
        apiAppId: readString(body, "api_app_id") ?? undefined,
      },
    });
  }
}
