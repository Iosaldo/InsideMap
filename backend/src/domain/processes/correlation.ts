import type { CanonicalEvent, NormalizedEvent } from "../events/canonical-event";

/**
 * Process correlation — MVP.
 *
 * The full correlation engine (spec §13) weighs correlation id, entity id,
 * temporal proximity and configured mappings, and stores a relationship type
 * with a confidence and its supporting evidence. This is deliberately not that.
 *
 * What it is: a deterministic, explainable mapping from an event to the process
 * it belongs to, using the dotted prefix of the event type — `checkout.payment.
 * completed` belongs to `checkout`. It is stated as a *rule*, not inferred, so
 * it carries no confidence figure and makes no causal claim. When the real
 * correlation engine lands it replaces this function and nothing else, because
 * everything downstream depends only on `processId`.
 */

/** Explicit mappings take precedence over the derived prefix. */
export type ProcessMapping = ReadonlyMap<string, string>;

export function deriveProcessId(
  event: NormalizedEvent,
  mappings: ProcessMapping = new Map(),
): string | null {
  const explicit = mappings.get(`${event.source}:${event.eventType}`) ?? mappings.get(event.eventType);
  if (explicit) return explicit;

  const [prefix] = event.eventType.split(".");
  if (!prefix) return null;

  const normalized = prefix.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
  return normalized.length > 0 ? normalized : null;
}

/**
 * The series a detector judges.
 *
 * Falls back to the source when no process could be derived, so that events from
 * an unmapped integration are still watched as a group rather than silently
 * excluded from detection.
 */
export function scopeKeyFor(event: Pick<CanonicalEvent, "processId" | "source">): string {
  return event.processId !== null ? `process:${event.processId}` : `source:${event.source}`;
}

export function scopeLabelFor(event: Pick<CanonicalEvent, "processId" | "source">): string {
  if (event.processId === null) return titleCase(event.source);
  return titleCase(event.processId);
}

function titleCase(value: string): string {
  return value
    .split(/[-_]/)
    .filter((part) => part.length > 0)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}
