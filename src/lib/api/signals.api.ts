import { EVENTS } from "@/mocks/events";
import { SIGNALS, SIGNAL_BY_ID } from "@/mocks/signals";
import { SEVERITY_RANK } from "@/lib/constants";
import { matchesSearch } from "@/lib/utils";
import type { OperationalEvent } from "@/types/event";
import type { Signal, SignalCategory, SignalFilters } from "@/types/signal";
import { notFound, request } from "./client";

export interface SignalQuery extends SignalFilters {
  limit?: number;
}

function applyFilters(signals: Signal[], query: SignalQuery) {
  return signals.filter((signal) => {
    if (query.categories?.length && !query.categories.includes(signal.category)) return false;
    if (query.severities?.length && !query.severities.includes(signal.severity)) return false;
    if (query.states?.length && !query.states.includes(signal.state)) return false;
    if (query.processIds?.length && !query.processIds.includes(signal.processId)) return false;
    if (query.minConfidence != null && signal.confidence < query.minConfidence) return false;
    return matchesSearch(query.search, signal.title, signal.summary, signal.processName, signal.detector);
  });
}

export function listSignals(query: SignalQuery = {}) {
  return request(() => {
    const filtered = applyFilters(SIGNALS, query);
    // Severity first, then recency: an operator reads top-down and must not have
    // to scan for the thing that matters most.
    const sorted = [...filtered].sort(
      (a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || b.detectedAt - a.detectedAt,
    );
    return query.limit ? sorted.slice(0, query.limit) : sorted;
  });
}

export function getSignal(id: string): Promise<Signal> {
  return request(() => {
    const signal = SIGNAL_BY_ID.get(id);
    if (!signal) notFound("signal");
    return signal;
  });
}

export function listSignalEvents(id: string): Promise<OperationalEvent[]> {
  return request(() => {
    const signal = SIGNAL_BY_ID.get(id);
    if (!signal) notFound("signal");
    return EVENTS.filter(
      (event) => event.signalIds.includes(id) || event.processId === signal.processId,
    ).slice(0, 12);
  });
}

export function listSignalCategoryCounts() {
  return request(() => {
    const counts = new Map<SignalCategory, number>();
    for (const signal of SIGNALS) {
      if (signal.state !== "active") continue;
      counts.set(signal.category, (counts.get(signal.category) ?? 0) + 1);
    }
    return counts;
  });
}

export function acknowledgeSignal(id: string, actor: string): Promise<Signal> {
  return request(() => {
    const signal = SIGNAL_BY_ID.get(id);
    if (!signal) notFound("signal");
    const updated: Signal = { ...signal, state: "acknowledged", acknowledgedBy: actor };
    SIGNAL_BY_ID.set(id, updated);
    const index = SIGNALS.findIndex((s) => s.id === id);
    if (index >= 0) SIGNALS[index] = updated;
    return updated;
  });
}

export function muteSignal(id: string): Promise<Signal> {
  return request(() => {
    const signal = SIGNAL_BY_ID.get(id);
    if (!signal) notFound("signal");
    const updated: Signal = { ...signal, state: "muted" };
    SIGNAL_BY_ID.set(id, updated);
    const index = SIGNALS.findIndex((s) => s.id === id);
    if (index >= 0) SIGNALS[index] = updated;
    return updated;
  });
}
