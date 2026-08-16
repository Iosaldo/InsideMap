import { computeObservations } from "../detection/detector";
import { quantile } from "../detection/statistics";
import { isFailureOutcome, type CanonicalEvent } from "../events/canonical-event";
import { scopeLabelFor } from "../processes/correlation";
import type { Signal } from "../signals/signal";
import type { ProcessConfigRecord } from "../../ports";
import type { TimeSeriesPoint } from "../shared/vocabulary";
import { computeHealth, round, slaCompliancePct } from "./health";
import type {
  ProcessDetailModel,
  ProcessOptionModel,
  ProcessSummaryModel,
} from "./read-models";

/**
 * Process read models, assembled from configuration plus observed events.
 *
 * Two decisions shape this file.
 *
 * **Metrics are derived, never stored.** Throughput, latency and error rate are
 * computed from the event log at read time by `computeObservations` — the same
 * function that builds the windows detectors judge. A process page and the
 * detector that fired on it therefore cannot disagree about what happened,
 * which they inevitably would if the page read a summary table someone else
 * maintained.
 *
 * **A process discovered from events but never configured still appears.** The
 * platform's claim is that it finds an organisation's processes; hiding the ones
 * nobody has filled in a form for would make that claim false. They render with
 * "Unassigned" descriptors and a real health reading.
 */

const HEALTH_SERIES_BUCKETS = 24;

/** `process:checkout` → `checkout`. */
export function processIdFromScopeKey(scopeKey: string): string {
  const separator = scopeKey.indexOf(":");
  return separator === -1 ? scopeKey : scopeKey.slice(separator + 1);
}

export interface ProcessInputs {
  configs: readonly ProcessConfigRecord[];
  /** Events across the whole window, for every process. */
  events: readonly CanonicalEvent[];
  /** Events over the immediately preceding window of equal length, for deltas. */
  previousEvents: readonly CanonicalEvent[];
  signals: readonly Signal[];
  windowStartMs: number;
  windowEndMs: number;
}

export function buildProcessSummaries(inputs: ProcessInputs): ProcessSummaryModel[] {
  const byProcess = groupByProcess(inputs.events);
  const previousByProcess = groupByProcess(inputs.previousEvents);
  const configByProcessId = indexConfigs(inputs.configs);

  // Union of configured and observed: a configured process that reported nothing
  // must still appear — as unmeasurable, which is the whole point.
  const processIds = new Set<string>([...configByProcessId.keys(), ...byProcess.keys()]);

  const summaries = [...processIds].map((processId) =>
    buildSummary({
      processId,
      config: configByProcessId.get(processId) ?? null,
      events: byProcess.get(processId) ?? [],
      previousEvents: previousByProcess.get(processId) ?? [],
      signals: inputs.signals.filter((signal) => signal.processId === processId),
      windowStartMs: inputs.windowStartMs,
      windowEndMs: inputs.windowEndMs,
    }),
  );

  return sortByAttention(summaries);
}

export function buildProcessDetail(
  inputs: ProcessInputs & { processId: string },
): ProcessDetailModel | null {
  const configByProcessId = indexConfigs(inputs.configs);
  const config = configByProcessId.get(inputs.processId) ?? null;
  const events = inputs.events.filter((event) => event.processId === inputs.processId);

  // Neither configured nor ever observed — genuinely absent, not merely empty.
  if (config === null && events.length === 0) return null;

  const signals = inputs.signals.filter((signal) => signal.processId === inputs.processId);
  const summary = buildSummary({
    processId: inputs.processId,
    config,
    events,
    previousEvents: inputs.previousEvents.filter(
      (event) => event.processId === inputs.processId,
    ),
    signals,
    windowStartMs: inputs.windowStartMs,
    windowEndMs: inputs.windowEndMs,
  });

  const health = computeHealth({
    observations: computeObservations(
      events,
      inputs.windowStartMs,
      inputs.windowEndMs,
      (event) => isFailureOutcome(event.outcome),
      quantile,
    ),
    slaTargetMs: config?.slaTargetMs ?? null,
    openSignalSeverities: openSeverities(signals),
  });

  const buckets = splitIntoBuckets(
    events,
    inputs.windowStartMs,
    inputs.windowEndMs,
    HEALTH_SERIES_BUCKETS,
  );

  return {
    ...summary,
    description: config?.description ?? "",
    businessImpact: config?.businessImpact ?? 0.5,
    healthContributions: health.contributions,
    latencySeries: seriesFrom(buckets, (window) => {
      const durations = durationsOf(window.events);
      return durations.length > 0 ? round(quantile(durations, 0.95), 1) : null;
    }),
    throughputSeries: seriesFrom(buckets, (window) =>
      round(window.events.length / Math.max((window.to - window.from) / 60_000, 1 / 60), 2),
    ),
    errorSeries: seriesFrom(buckets, (window) =>
      window.events.length === 0
        ? null
        : round(
            (window.events.filter((event) => isFailureOutcome(event.outcome)).length /
              window.events.length) *
              100,
            2,
          ),
    ),
    sources: [...new Set(events.map((event) => event.source))].sort(),
  };
}

export function buildProcessOptions(
  summaries: readonly ProcessSummaryModel[],
): ProcessOptionModel[] {
  return summaries.map((summary) => ({
    id: summary.id,
    name: summary.name,
    status: summary.status,
  }));
}

export function buildProcessDomains(
  summaries: readonly ProcessSummaryModel[],
): string[] {
  return [...new Set(summaries.map((summary) => summary.domain))].sort();
}

// ---------------------------------------------------------------------------

function buildSummary(params: {
  processId: string;
  config: ProcessConfigRecord | null;
  events: readonly CanonicalEvent[];
  previousEvents: readonly CanonicalEvent[];
  signals: readonly Signal[];
  windowStartMs: number;
  windowEndMs: number;
}): ProcessSummaryModel {
  const { processId, config, events, previousEvents, signals } = params;

  const observations = computeObservations(
    events,
    params.windowStartMs,
    params.windowEndMs,
    (event) => isFailureOutcome(event.outcome),
    quantile,
  );

  const slaTargetMs = config?.slaTargetMs ?? null;
  const openSignals = signals.filter(isOpen);

  const health = computeHealth({
    observations,
    slaTargetMs,
    openSignalSeverities: openSeverities(signals),
  });

  const previousHealth = computeHealth({
    observations: computeObservations(
      previousEvents,
      params.windowStartMs - (params.windowEndMs - params.windowStartMs),
      params.windowStartMs,
      (event) => isFailureOutcome(event.outcome),
      quantile,
    ),
    slaTargetMs,
    // The previous window's signal pressure is not reconstructible from the
    // current signal set, so the comparison is made on observation alone.
    openSignalSeverities: [],
  });

  const dayAgo = params.windowEndMs - 24 * 60 * 60 * 1000;
  const buckets = splitIntoBuckets(
    events,
    params.windowStartMs,
    params.windowEndMs,
    HEALTH_SERIES_BUCKETS,
  );

  return {
    id: processId,
    name: config?.displayName ?? scopeLabelFor({ processId, source: processId }),
    slug: config?.slug ?? processId,
    domain: config?.domain ?? "Unassigned",
    owner: config?.owner ?? "Unassigned",
    ownerTeam: config?.ownerTeam ?? "Unassigned",
    status: health.status,
    healthScore: health.score,
    healthDelta:
      health.score !== null && previousHealth.score !== null
        ? round(health.score - previousHealth.score, 1)
        : null,
    throughputPerMin: round(observations.throughputPerMinute, 2),
    avgDurationMs:
      observations.latencyMeanMs !== null ? round(observations.latencyMeanMs, 1) : null,
    p95DurationMs:
      observations.latencyP95Ms !== null ? round(observations.latencyP95Ms, 1) : null,
    errorRatePct: round(observations.errorRate * 100, 2),
    slaCompliancePct: slaCompliancePct(durationsOf(events), slaTargetMs),
    slaTargetMs,
    volume24h: events.filter((event) => event.timestamp >= dayAgo).length,
    activeSignals: openSignals.length,
    healthSeries: seriesFrom(buckets, (window) => {
      if (window.events.length === 0) return null;
      const reading = computeHealth({
        observations: computeObservations(
          window.events,
          window.from,
          window.to,
          (event) => isFailureOutcome(event.outcome),
          quantile,
        ),
        slaTargetMs,
        openSignalSeverities: [],
      });
      return reading.score;
    }),
    lastEventAt: events.reduce<number | null>(
      (latest, event) => (latest === null || event.timestamp > latest ? event.timestamp : latest),
      null,
    ),
  };
}

/**
 * Ordering: what needs attention first.
 *
 * `unknown` sorts above `normal` deliberately. A process nobody can measure is a
 * more urgent question than a process measured and found healthy, and burying it
 * at the bottom of the list is how a dead collector goes unnoticed for a week.
 */
const STATUS_RANK: Readonly<Record<string, number>> = Object.freeze({
  critical: 0,
  warning: 1,
  unknown: 2,
  normal: 3,
});

function sortByAttention(summaries: ProcessSummaryModel[]): ProcessSummaryModel[] {
  return [...summaries].sort(
    (a, b) =>
      (STATUS_RANK[a.status] ?? 9) - (STATUS_RANK[b.status] ?? 9) ||
      (a.healthScore ?? 0) - (b.healthScore ?? 0) ||
      a.name.localeCompare(b.name),
  );
}

function indexConfigs(
  configs: readonly ProcessConfigRecord[],
): Map<string, ProcessConfigRecord> {
  return new Map(
    configs.map((config) => [processIdFromScopeKey(config.scopeKey), config] as const),
  );
}

function groupByProcess(
  events: readonly CanonicalEvent[],
): Map<string, CanonicalEvent[]> {
  const grouped = new Map<string, CanonicalEvent[]>();
  for (const event of events) {
    if (event.processId === null) continue;
    const bucket = grouped.get(event.processId);
    if (bucket) bucket.push(event);
    else grouped.set(event.processId, [event]);
  }
  return grouped;
}

function isOpen(signal: Signal): boolean {
  return signal.state === "active" || signal.state === "acknowledged";
}

function openSeverities(signals: readonly Signal[]) {
  return signals.filter(isOpen).map((signal) => signal.severity);
}

function durationsOf(events: readonly CanonicalEvent[]): number[] {
  return events
    .map((event) => event.durationMs)
    .filter((duration): duration is number => duration !== null && Number.isFinite(duration));
}

interface Bucket {
  from: number;
  to: number;
  events: CanonicalEvent[];
}

function splitIntoBuckets(
  events: readonly CanonicalEvent[],
  from: number,
  to: number,
  count: number,
): Bucket[] {
  const width = Math.max(to - from, 1) / count;
  const buckets: Bucket[] = Array.from({ length: count }, (_unused, index) => ({
    from: from + index * width,
    to: from + (index + 1) * width,
    events: [],
  }));

  for (const event of events) {
    if (event.timestamp < from || event.timestamp > to) continue;
    const index = Math.min(count - 1, Math.floor((event.timestamp - from) / width));
    buckets[index]?.events.push(event);
  }

  return buckets;
}

/**
 * Turns buckets into a series, dropping points the bucket could not measure.
 *
 * A gap in a series is honest; a zero in place of a gap is not.
 */
function seriesFrom(
  buckets: readonly Bucket[],
  value: (bucket: Bucket) => number | null,
): TimeSeriesPoint[] {
  const points: TimeSeriesPoint[] = [];
  for (const bucket of buckets) {
    const computed = value(bucket);
    if (computed !== null) points.push({ t: Math.round(bucket.from), value: computed });
  }
  return points;
}

export { splitIntoBuckets, durationsOf, isOpen };
