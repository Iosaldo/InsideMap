import type { Evidence, Signal, SignalFilters, SignalHypothesis } from "@/types/signal";
import { http, queryString } from "./client";

/**
 * Signals, from the API.
 *
 * The first domain wired to real data. The API's signal model and the console's
 * are close enough that this adapter is thin — but it exists rather than being
 * skipped, because "the shapes happen to match today" is not something a screen
 * should depend on across two deployables.
 */

export interface SignalQuery extends SignalFilters {
  limit?: number;
}

/**
 * A signal as the API sends it.
 *
 * A superset of the console's `Signal`: it also carries the tenant, the
 * decomposed risk score and the fingerprint, none of which any screen renders.
 * They are dropped here rather than leaked into the UI's type, so a component
 * cannot start depending on an internal of the detection engine.
 */
interface ApiSignal extends Omit<Signal, "processId" | "evidence" | "hypotheses"> {
  organizationId: string;
  fingerprint: string;
  /** Null until correlation resolves a process for the events behind it. */
  processId: string | null;
  evidence: Array<Omit<Evidence, "baseline"> & { baseline: number | null }>;
  hypotheses: SignalHypothesis[];
  risk: unknown;
}

/**
 * The events a signal rests on, as `GET /signals/:id/events` returns them.
 *
 * Deliberately not `OperationalEvent`: the API sends what the detail view
 * renders and no payloads, and typing it as a full event would be a promise the
 * endpoint does not keep.
 */
export interface CorrelatedEvent {
  id: string;
  timestamp: number;
  type: string;
  source: string;
  status: string;
  severity: string;
  durationMs: number | null;
  message: string;
  correlationId: string | null;
  processId: string | null;
}

function toSignal(signal: ApiSignal): Signal {
  const { organizationId: _organizationId, fingerprint: _fingerprint, risk: _risk, ...rest } = signal;

  return {
    ...rest,
    // The console treats an unmapped signal as belonging to no process rather
    // than to one called "null".
    processId: signal.processId ?? "",
    evidence: signal.evidence.map((item) => ({
      ...item,
      baseline: item.baseline ?? undefined,
    })),
    hypotheses: signal.hypotheses,
  };
}

export function listSignals(query: SignalQuery = {}): Promise<Signal[]> {
  const search = queryString({
    search: query.search,
    categories: query.categories,
    severities: query.severities,
    states: query.states,
    processIds: query.processIds,
    minConfidence: query.minConfidence,
    limit: query.limit,
  });

  // Ordering is the API's job — severity first, then recency — so an operator
  // reading top-down sees the same thing regardless of which client asked.
  return http<ApiSignal[]>(`/signals${search}`).then((signals) => signals.map(toSignal));
}

export function getSignal(id: string): Promise<Signal> {
  return http<ApiSignal>(`/signals/${encodeURIComponent(id)}`).then(toSignal);
}

export function listSignalEvents(id: string): Promise<CorrelatedEvent[]> {
  return http<CorrelatedEvent[]>(`/signals/${encodeURIComponent(id)}/events`);
}

/**
 * Acknowledging takes ownership of a signal.
 *
 * No actor is sent: the API records who from the credential that authenticated
 * the request. A client-supplied name would be unverified, and an audit trail
 * that trusts the client about identity is not an audit trail.
 */
export function acknowledgeSignal(id: string): Promise<Signal> {
  return http<ApiSignal>(`/signals/${encodeURIComponent(id)}/acknowledge`, {
    method: "POST",
  }).then(toSignal);
}

export function muteSignal(id: string): Promise<Signal> {
  return http<ApiSignal>(`/signals/${encodeURIComponent(id)}/mute`, { method: "POST" }).then(
    toSignal,
  );
}
