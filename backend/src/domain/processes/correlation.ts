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

  // LLM calls share the `llm.<operation>` family, so the prefix would collapse
  // every app into one process named `llm`. The emitting service is the process,
  // matching how OpenTelemetry groups by `service.name`.
  if (event.eventType.startsWith("llm.")) {
    const service =
      (typeof event.metadata.service === "string" && event.metadata.service) ||
      event.entityId?.split("/")[0];
    if (service) {
      const fromService = service
        .replace(/\./g, "-")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, "");
      if (fromService.length > 0) return fromService;
    }
  }

  const [prefix] = event.eventType.split(".");
  if (!prefix) return null;

  const normalized = prefix.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
  return normalized.length > 0 ? normalized : null;
}

/**
 * GitHub event names that describe *work finishing* rather than work happening.
 *
 * These three are the only ones carrying a provider-reported conclusion, and
 * `workflow_run` is the only one carrying a duration. Everything else GitHub
 * sends — a push, an opened pull request, a star — reports that something
 * occurred, with no notion of it having succeeded or failed.
 */
const GITHUB_OUTCOME_EVENTS = new Set(["workflow_run", "check_run", "deployment_status"]);

/**
 * GitHub event names that belong on the repository's CI process.
 *
 * Outcome events are the ones detectors judge. `create` and `delete` join the
 * same process so the map can show branch lifecycle, but they arrive with a
 * `neutral` outcome and are excluded from error-rate observations — they must
 * not dilute the failure rate the CI detector reads.
 */
const GITHUB_PROCESS_EVENTS = new Set([...GITHUB_OUTCOME_EVENTS, "create", "delete"]);

/**
 * The process a delivery belongs to, when it arrived through an integration.
 *
 * `deriveProcessId` splits on the dotted prefix, which for GitHub shatters one
 * repository into `push`, `pull_request`, `workflow_run` and so on — a dozen
 * unrelated series, none of which is a thing anyone would call a process. This
 * groups the delivery-outcome events of one repository instead, which is what
 * "is this repository's pipeline healthy" actually needs.
 *
 * Deliberately narrow. Pushes and pull requests keep the derived prefix rather
 * than joining the CI scope: they are always `success` and carry no duration, so
 * folding them in would dilute exactly the failure rate the CI detector reads.
 * Branch create/delete are the exception: they are `neutral`, so they can share
 * the process for the map without entering the rate. Returning null defers to
 * the caller's existing derivation.
 */
export function processIdForDelivery(
  integration: { vendor: string; externalId: string | null },
  event: NormalizedEvent,
): string | null {
  if (integration.vendor === "slack") {
    const channel = event.entityId;
    if (!channel) return null;
    return processIdForResource("slack", channel);
  }

  if (integration.externalId === null) return null;

  const [name] = event.eventType.split(".");
  if (!name || !GITHUB_PROCESS_EVENTS.has(name)) return null;

  return processIdForResource(integration.vendor, integration.externalId);
}

/**
 * The process a connected resource is judged as, or null when the vendor has no
 * such notion.
 *
 * Shared by ingestion — which routes events to it — and by provisioning, which
 * creates the process row. They must agree exactly: a provisioned scope key that
 * differs from the routed one by a character produces a process with no events
 * and events with no configuration, and nothing anywhere would report an error.
 */
export function processIdForResource(vendor: string, resourceId: string): string | null {
  if (vendor === "github") return `github-${slug(resourceId)}-ci`;
  if (vendor === "slack") return `slack-${slug(resourceId)}`;
  return null;
}

/** The same identity as a scope key, for callers that store or query one. */
export function processScopeKeyForResource(vendor: string, resourceId: string): string | null {
  const processId = processIdForResource(vendor, resourceId);
  return processId === null ? null : `process:${processId}`;
}

/** `acme/Checkout-API` → `acme-checkout-api`. Stable, readable, URL-safe. */
function slug(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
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
