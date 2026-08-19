<<<<<<< HEAD
import { EVENTS } from "@/mocks/events";
import { SIGNALS, SIGNAL_BY_ID } from "@/mocks/signals";
import { SEVERITY_RANK } from "@/lib/constants";
import { matchesSearch } from "@/lib/utils";
import type { OperationalEvent } from "@/types/event";
import type { Signal, SignalCategory, SignalFilters } from "@/types/signal";
import { http, notFound, resolve, toQuery } from "./client";
import { toOperationalEvent, type WireEvent } from "./wire";
=======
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
>>>>>>> origin/main

export interface SignalQuery extends SignalFilters {
  limit?: number;
}

<<<<<<< HEAD
function applyFilters(signals: Signal[], query: SignalQuery) {
  return signals.filter((signal) => {
    if (query.categories?.length && !query.categories.includes(signal.category)) return false;
    if (query.severities?.length && !query.severities.includes(signal.severity)) return false;
    if (query.states?.length && !query.states.includes(signal.state)) return false;
    if (query.processIds?.length && (signal.processId === null || !query.processIds.includes(signal.processId))) {
      return false;
    }
    if (query.minConfidence != null && signal.confidence < query.minConfidence) return false;
    return matchesSearch(query.search, signal.title, signal.summary, signal.processName, signal.detector);
  });
}

/**
 * The API returns everything the domain holds, including fields the console has
 * no use for: `organizationId`, which is implicit in the session, and
 * `fingerprint`, which identifies a condition internally. They are dropped here
 * rather than carried into client state, where a tenant id has a habit of
 * ending up in a query parameter later.
 */
function toSignal(wire: Signal & Record<string, unknown>): Signal {
  const { organizationId: _organizationId, fingerprint: _fingerprint, ...signal } = wire;
  return signal as Signal;
}

export function listSignals(query: SignalQuery = {}) {
  return resolve(
    () => {
      const filtered = applyFilters(SIGNALS, query);
      // Severity first, then recency: an operator reads top-down and must not have
      // to scan for the thing that matters most.
      const sorted = [...filtered].sort(
        (a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || b.detectedAt - a.detectedAt,
      );
      return query.limit ? sorted.slice(0, query.limit) : sorted;
    },
    async () => {
      const wire = await http<Array<Signal & Record<string, unknown>>>(
        `/signals${toQuery({
          search: query.search,
          categories: query.categories,
          severities: query.severities,
          states: query.states,
          processIds: query.processIds,
          minConfidence: query.minConfidence,
          limit: query.limit,
        })}`,
      );
      return wire.map(toSignal);
    },
  );
}

export function getSignal(id: string): Promise<Signal> {
  return resolve(
    () => {
      const signal = SIGNAL_BY_ID.get(id);
      if (!signal) notFound("signal");
      return signal;
    },
    async () => toSignal(await http(`/signals/${encodeURIComponent(id)}`)),
  );
}

export function listSignalEvents(id: string): Promise<OperationalEvent[]> {
  return resolve(
    () => {
      const signal = SIGNAL_BY_ID.get(id);
      if (!signal) notFound("signal");
      return EVENTS.filter(
        (event) => event.signalIds.includes(id) || event.processId === signal.processId,
      ).slice(0, 12);
    },
    async () => {
      const wire = await http<WireEvent[]>(`/signals/${encodeURIComponent(id)}/events`);
      return wire.map(toOperationalEvent);
    },
  );
}

export function listSignalCategoryCounts() {
  return resolve(
    () => {
      const counts = new Map<SignalCategory, number>();
      for (const signal of SIGNALS) {
        if (signal.state !== "active") continue;
        counts.set(signal.category, (counts.get(signal.category) ?? 0) + 1);
      }
      return counts;
    },
    async () => {
      const wire = await http<Array<{ category: SignalCategory; count: number }>>(
        "/signals/category-counts",
      );
      return new Map(wire.map((entry) => [entry.category, entry.count] as const));
    },
  );
}

/**
 * `actor` is accepted but not sent.
 *
 * The endpoint attributes the acknowledgement to the credential that made the
 * call, which under the proxy is one shared service key. Sending a client-chosen
 * name for the audit record would be worse than the gap it papers over — an
 * audit trail that can be dictated by the thing being audited is not one. The
 * parameter stays so the call site does not change when user authentication
 * lands and the proxy starts forwarding a real identity.
 */
export function acknowledgeSignal(id: string, actor: string): Promise<Signal> {
  return resolve(
    () => {
      const signal = SIGNAL_BY_ID.get(id);
      if (!signal) notFound("signal");
      const updated: Signal = { ...signal, state: "acknowledged", acknowledgedBy: actor };
      SIGNAL_BY_ID.set(id, updated);
      const index = SIGNALS.findIndex((s) => s.id === id);
      if (index >= 0) SIGNALS[index] = updated;
      return updated;
    },
    async () =>
      toSignal(
        await http(`/signals/${encodeURIComponent(id)}/acknowledge`, { method: "POST" }),
      ),
  );
}

export function muteSignal(id: string): Promise<Signal> {
  return resolve(
    () => {
      const signal = SIGNAL_BY_ID.get(id);
      if (!signal) notFound("signal");
      const updated: Signal = { ...signal, state: "muted" };
      SIGNAL_BY_ID.set(id, updated);
      const index = SIGNALS.findIndex((s) => s.id === id);
      if (index >= 0) SIGNALS[index] = updated;
      return updated;
    },
    async () =>
      toSignal(await http(`/signals/${encodeURIComponent(id)}/mute`, { method: "POST" })),
=======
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
>>>>>>> origin/main
  );
}
