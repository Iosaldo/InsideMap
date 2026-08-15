import { createHash } from "node:crypto";

import type { NormalizedEvent } from "./canonical-event";

/**
 * Idempotency.
 *
 * Every webhook provider re-delivers. Stripe retries on any non-2xx, GitHub
 * retries on timeout, and queue-based collectors deliver at-least-once by
 * design. Duplicate delivery is therefore the expected case, not the error
 * case, and the pipeline must absorb it without producing a second business
 * effect.
 *
 * The key is derived from `organizationId + source + sourceEventId`. It is
 * hashed to a fixed 64-character digest so the uniqueness constraint indexes a
 * predictable width regardless of how long a provider's identifiers are, and so
 * that identifiers which may themselves be sensitive are not duplicated in
 * plaintext across an index.
 */

/** Separator that cannot appear in a hex digest or a URL-safe source name. */
const FIELD_SEPARATOR = " ";

export type IdempotencyBasis = "source-event-id" | "content-digest";

export interface IdempotencyKey {
  value: string;
  /**
   * Which rule produced the key. Persisted alongside the event because the two
   * bases carry genuinely different guarantees, and an operator debugging a
   * duplicate needs to know which one applied.
   */
  basis: IdempotencyBasis;
}

/**
 * Derives the idempotency key for a normalized event.
 *
 * When the source supplies a stable event id, that id is authoritative: two
 * deliveries of the same source event collapse to one, even if the payload was
 * re-serialised differently in between.
 *
 * When it does not — plenty of generic webhooks post bare JSON with no id — we
 * fall back to a digest of the semantically meaningful fields. This is a weaker
 * guarantee and it is deliberately narrow: two genuinely distinct events that
 * are identical in type, entity, timestamp *and* payload are indistinguishable
 * to us, so treating them as one is the only defensible choice. Widening the
 * basis (e.g. dropping the payload) would silently discard real events.
 */
export function deriveIdempotencyKey(
  organizationId: string,
  event: NormalizedEvent,
): IdempotencyKey {
  const sourceEventId = event.sourceEventId.trim();

  if (sourceEventId.length > 0) {
    return {
      value: digest([organizationId, event.source, sourceEventId]),
      basis: "source-event-id",
    };
  }

  return {
    value: digest([
      organizationId,
      event.source,
      event.eventType,
      event.entityType ?? "",
      event.entityId ?? "",
      String(event.timestamp),
      stableStringify(event.payload),
    ]),
    basis: "content-digest",
  };
}

function digest(parts: readonly string[]): string {
  return createHash("sha256").update(parts.join(FIELD_SEPARATOR)).digest("hex");
}

/**
 * Deterministic JSON serialisation.
 *
 * `JSON.stringify` preserves insertion order, so two structurally identical
 * payloads that arrived with different key ordering would otherwise produce
 * different digests and defeat the fallback. Keys are sorted at every depth.
 */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }

  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }

  const entries = Object.entries(value as Record<string, unknown>)
    // `undefined` members are dropped by JSON.stringify; drop them here too so
    // the digest matches what round-trips through storage.
    .filter(([, member]) => member !== undefined)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([key, member]) => `${JSON.stringify(key)}:${stableStringify(member)}`);

  return `{${entries.join(",")}}`;
}
