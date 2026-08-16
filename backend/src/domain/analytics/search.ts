import type { CanonicalEvent } from "../events/canonical-event";
import type { Signal } from "../signals/signal";
import type { ProcessSummaryModel, SearchResultModel } from "./read-models";

/**
 * Federated search across the domains that exist.
 *
 * Substring matching over fields an operator would actually type, not a ranked
 * index — and the API says so rather than implying relevance it cannot compute.
 * Each result carries `matchedOn`, so a hit that looks unrelated can be
 * explained instead of eroding trust in the palette.
 *
 * Per-group caps exist so one noisy domain cannot crowd the others out: an
 * organisation with 40,000 events and 6 processes would otherwise return an
 * events-only palette, which is precisely when finding the process matters.
 */

const PER_GROUP_LIMIT = 5;
const MIN_QUERY_LENGTH = 2;

export function runSearch(params: {
  query: string;
  processes: readonly ProcessSummaryModel[];
  signals: readonly Signal[];
  events: readonly CanonicalEvent[];
}): SearchResultModel[] {
  const needle = params.query.trim().toLowerCase();
  if (needle.length < MIN_QUERY_LENGTH) return [];

  return [
    ...matchProcesses(needle, params.processes),
    ...matchSignals(needle, params.signals),
    ...matchEvents(needle, params.events),
  ];
}

function matchProcesses(
  needle: string,
  processes: readonly ProcessSummaryModel[],
): SearchResultModel[] {
  const results: SearchResultModel[] = [];

  for (const process of processes) {
    const field = firstMatch(needle, [
      ["name", process.name],
      ["owner", process.owner],
      ["team", process.ownerTeam],
      ["domain", process.domain],
      ["id", process.id],
    ]);
    if (!field) continue;

    results.push({
      id: process.id,
      group: "process",
      title: process.name,
      subtitle: `${process.domain} · ${process.ownerTeam}`,
      href: `/processes/${process.id}`,
      matchedOn: field,
    });
    if (results.length >= PER_GROUP_LIMIT) break;
  }

  return results;
}

function matchSignals(needle: string, signals: readonly Signal[]): SearchResultModel[] {
  const results: SearchResultModel[] = [];

  for (const signal of signals) {
    const field = firstMatch(needle, [
      ["title", signal.title],
      ["summary", signal.summary],
      ["process", signal.processName],
      ["detector", signal.detector],
      ["id", signal.id],
    ]);
    if (!field) continue;

    results.push({
      id: signal.id,
      group: "signal",
      title: signal.title,
      subtitle: `${signal.severity} · ${signal.processName}`,
      href: `/signals/${signal.id}`,
      matchedOn: field,
    });
    if (results.length >= PER_GROUP_LIMIT) break;
  }

  return results;
}

function matchEvents(needle: string, events: readonly CanonicalEvent[]): SearchResultModel[] {
  const results: SearchResultModel[] = [];

  for (const event of events) {
    const field = firstMatch(needle, [
      ["type", event.eventType],
      ["message", event.message],
      ["correlation id", event.correlationId ?? ""],
      ["source", event.source],
      ["id", event.id],
    ]);
    if (!field) continue;

    results.push({
      id: event.id,
      group: "event",
      title: event.eventType,
      subtitle: event.message.slice(0, 120),
      href: `/events?event=${encodeURIComponent(event.id)}`,
      matchedOn: field,
    });
    if (results.length >= PER_GROUP_LIMIT) break;
  }

  return results;
}

/** Returns the name of the first field containing the needle, or null. */
function firstMatch(
  needle: string,
  fields: ReadonlyArray<readonly [string, string]>,
): string | null {
  for (const [name, value] of fields) {
    if (value.toLowerCase().includes(needle)) return name;
  }
  return null;
}
