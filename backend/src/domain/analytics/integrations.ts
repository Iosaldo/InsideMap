import { ingestionLagMs, isFailureOutcome, type CanonicalEvent } from "../events/canonical-event";
import { quantile } from "../detection/statistics";
import type { HealthStatus } from "../shared/vocabulary";
import { round } from "./health";
import type { IntegrationModel, IntegrationState } from "./read-models";

/**
 * Integration health, derived from what each source actually delivered.
 *
 * An integration here is a **source that has delivered events**, not a row in a
 * table somebody remembered to keep current. That choice makes the health
 * reading impossible to fake: a source is connected because events arrived, and
 * it is disconnected because they stopped.
 *
 * The consequence worth stating: an integration that was configured but has
 * never delivered anything does not appear. It has no observed history, so there
 * is nothing truthful to say about its health.
 */

/** No event for this long and the source is treated as silent, not healthy. */
const SILENCE_THRESHOLD_MS = 60 * 60 * 1000;

/** Lag beyond this means the collector is behind, even while delivering. */
const DEGRADED_LAG_MS = 5 * 60 * 1000;

const DEGRADED_ERROR_RATE = 0.05;
const FAILING_ERROR_RATE = 0.2;

interface SourceProfile {
  vendor: string;
  category: string;
  description: string;
}

/**
 * Presentation metadata for the sources this platform has adapters for.
 *
 * Unknown sources are described as generic rather than guessed at — the webhook
 * endpoint accepts any handle, and inventing a vendor for one would put a made-up
 * fact in an operator's integrations page.
 */
const PROFILES: Readonly<Record<string, SourceProfile>> = Object.freeze({
  stripe: {
    vendor: "Stripe",
    category: "payments",
    description: "Payment intents, charges and payouts.",
  },
  github: {
    vendor: "GitHub",
    category: "development",
    description: "Workflow runs, deployments and pull request activity.",
  },
  slack: {
    vendor: "Slack",
    category: "communication",
    description: "Workspace events relayed through the Events API.",
  },
  generic: {
    vendor: "Generic webhook",
    category: "productivity",
    description: "Any system posting the canonical event schema directly.",
  },
});

export function buildIntegrations(params: {
  events: readonly CanonicalEvent[];
  windowEndMs: number;
}): IntegrationModel[] {
  const bySource = new Map<string, CanonicalEvent[]>();
  for (const event of params.events) {
    const bucket = bySource.get(event.source);
    if (bucket) bucket.push(event);
    else bySource.set(event.source, [event]);
  }

  return [...bySource.entries()]
    .map(([source, events]) => buildIntegration(source, events, params.windowEndMs))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function buildIntegration(
  source: string,
  events: readonly CanonicalEvent[],
  now: number,
): IntegrationModel {
  const profile = PROFILES[source] ?? {
    vendor: titleCase(source),
    category: "productivity",
    description: "Delivering events through the ingestion API.",
  };

  const timestamps = events.map((event) => event.timestamp);
  const lastEventAt = timestamps.length > 0 ? Math.max(...timestamps) : null;
  const connectedAt = timestamps.length > 0 ? Math.min(...timestamps) : null;

  const failures = events.filter((event) => isFailureOutcome(event.outcome)).length;
  const errorRate = events.length === 0 ? null : failures / events.length;

  const lags = events.map((event) => ingestionLagMs(event));
  const lagP95Ms = lags.length > 0 ? quantile(lags, 0.95) : null;

  const dayAgo = now - 24 * 60 * 60 * 1000;
  const silentFor = lastEventAt === null ? null : now - lastEventAt;

  const state = stateOf({ silentFor, errorRate, lagP95Ms });

  return {
    id: source,
    name: profile.vendor,
    vendor: profile.vendor,
    category: profile.category,
    state,
    health: healthOf(state),
    description: profile.description,
    connectedAt,
    lastEventAt,
    eventsProcessed24h: events.filter((event) => event.timestamp >= dayAgo).length,
    eventsProcessedTotal: events.length,
    errorRatePct: errorRate === null ? null : round(errorRate * 100, 2),
    ingestLagSeconds: lagP95Ms === null ? null : round(lagP95Ms / 1000, 1),
    mappedProcesses: [
      ...new Set(
        events
          .map((event) => event.processId)
          .filter((processId): processId is string => processId !== null),
      ),
    ].sort(),
  };
}

function stateOf(params: {
  silentFor: number | null;
  errorRate: number | null;
  lagP95Ms: number | null;
}): IntegrationState {
  if (params.silentFor === null) return "disconnected";
  if (params.silentFor > SILENCE_THRESHOLD_MS) return "disconnected";
  if (params.errorRate !== null && params.errorRate >= FAILING_ERROR_RATE) return "error";
  if (params.errorRate !== null && params.errorRate >= DEGRADED_ERROR_RATE) return "degraded";
  if (params.lagP95Ms !== null && params.lagP95Ms > DEGRADED_LAG_MS) return "degraded";
  return "connected";
}

/**
 * A disconnected source maps to `unknown`, not to `critical`.
 *
 * Silence is an absence of measurement, not a measurement of failure. The
 * console renders the two differently on purpose, and collapsing them here would
 * undo that distinction one layer below where it is visible.
 */
function healthOf(state: IntegrationState): HealthStatus {
  switch (state) {
    case "connected":
      return "normal";
    case "degraded":
      return "warning";
    case "error":
      return "critical";
    case "disconnected":
      return "unknown";
  }
}

function titleCase(value: string): string {
  return value
    .split(/[-_.\s]/)
    .filter((part) => part.length > 0)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}
