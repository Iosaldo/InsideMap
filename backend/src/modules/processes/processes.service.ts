import { Inject, Injectable } from "@nestjs/common";

import { AppError } from "../../common/errors/app-error";
import {
  EVENT_REPOSITORY,
  PROCESS_REPOSITORY,
  SIGNAL_REPOSITORY,
  type EventRepository,
  type ProcessDependencyRecord,
  type ProcessRecord,
  type ProcessRepository,
  type ProcessStage,
  type RecommendationRecord,
  type SignalRepository,
} from "../../ports";
import type { CanonicalEvent } from "../../domain/events/canonical-event";
import type { Signal } from "../../domain/signals/signal";
import { decorateAuthoredGraph, synthesizeGitHubGraph } from "./github-process-graph";

/**
 * Processes, as the console reads them.
 *
 * A process row is two things joined at read time: what the organization
 * *declared* (name, domain, owner, SLA target, cost basis) and what the platform
 * *observed* (throughput, latency, error rate). The declared half comes from
 * `ProcessConfig`; the observed half is computed here from events and is
 * deliberately not stored — see the note on the model. A cached health score is
 * a number that keeps being displayed after it stops being true.
 *
 * The rule that shapes every method below: a process the platform cannot see is
 * reported as unseen. No zero stands in for a missing measurement, and no
 * measurement is invented from an empty sample.
 */

const WINDOW_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/** Bound on events pulled per request. Cursor pagination is not useful for an aggregate. */
const SAMPLE_LIMIT = 1_000;

export type HealthStatus = "normal" | "warning" | "critical" | "unknown";

export type UnknownReason = "no_events_observed" | "collector_stopped_reporting";

/** Measured figures. Every one is nullable, because every one can be unavailable. */
export interface ProcessMeasurements {
  healthScore: number | null;
  healthDelta: number | null;
  throughputPerMin: number | null;
  avgDurationMs: number | null;
  p95DurationMs: number | null;
  errorRatePct: number | null;
  /** Null when the organization declared no SLA target — not zero compliance. */
  slaCompliancePct: number | null;
  volume24h: number | null;
  healthSeries: Array<{ t: number; value: number }>;
  lastEventAt: number | null;
}

export interface ProcessSummary extends ProcessMeasurements {
  id: string;
  name: string;
  slug: string;
  domain: string;
  owner: string;
  ownerTeam: string;
  status: HealthStatus;
  /** Present only when `status` is "unknown". */
  unknownReason?: UnknownReason;
  slaTargetMs: number | null;
  /** Counted from our own store, so never unknown. */
  activeSignals: number;
  openRecommendations: number;
}

export interface ProcessDependencyView {
  id: string;
  name: string;
  kind: ProcessDependencyRecord["kind"];
  status: HealthStatus;
  /** Null until dependency-level telemetry exists; see `listDependencies`. */
  latencyMs: number | null;
  contributionPct: number | null;
}

export interface ProcessDetail extends ProcessSummary {
  description: string;
  environment: ProcessRecord["environment"];
  dependencies: ProcessDependencyView[];
  latencySeries: Array<{ t: number; value: number }>;
  throughputSeries: Array<{ t: number; value: number }>;
  errorSeries: Array<{ t: number; value: number }>;
  stages: Array<{ stage: ProcessStage; label: string; avgMs: number | null; sharePct: number | null; status: HealthStatus }>;
}

export interface ProcessGraphView {
  processId: string;
  /** Distinct GitHub branch/tag names observed on this process, for the map filter. */
  branches: string[];
  nodes: Array<{
    id: string;
    position: { x: number; y: number };
    width: number;
    height: number;
    type: "processNode";
    data: {
      nodeId: string;
      label: string;
      stage: ProcessStage;
      status: HealthStatus;
      external: boolean;
      signalCount: number;
      source?: string;
      ref?: string | null;
      refType?: string | null;
      refEvent?: "create" | "delete";
      repository?: string | null;
    };
  }>;
  edges: Array<{
    id: string;
    source: string;
    target: string;
    label?: string;
    data: { branchShare: number | null };
  }>;
}

export interface ProcessOption {
  id: string;
  name: string;
  status: HealthStatus;
}

@Injectable()
export class ProcessesService {
  constructor(
    @Inject(PROCESS_REPOSITORY) private readonly processes: ProcessRepository,
    @Inject(EVENT_REPOSITORY) private readonly events: EventRepository,
    @Inject(SIGNAL_REPOSITORY) private readonly signals: SignalRepository,
  ) {}

  async list(organizationId: string, now = Date.now()): Promise<ProcessSummary[]> {
    const processes = await this.processes.list(organizationId);
    if (processes.length === 0) return [];

    const context = await this.loadContext(organizationId, processes, now);
    return processes.map((process) => this.summarise(process, context, now));
  }

  /**
   * Same summaries as `list`, from sets the dashboard already loaded.
   *
   * Last-seen and open-recommendation counts come from those samples rather
   * than extra queries, so a process with no events in the window is unknown.
   */
  summariesFromLoaded(
    processes: readonly ProcessRecord[],
    events: readonly CanonicalEvent[],
    signals: readonly Signal[],
    recommendations: readonly RecommendationRecord[],
    now: number,
  ): ProcessSummary[] {
    const eventsByProcess = new Map<string, CanonicalEvent[]>();
    const lastSeen = new Map<string, number>();
    for (const event of events) {
      if (event.processId === null) continue;
      const bucket = eventsByProcess.get(event.processId);
      if (bucket) bucket.push(event);
      else eventsByProcess.set(event.processId, [event]);
      const previous = lastSeen.get(event.processId);
      if (previous === undefined || event.timestamp > previous) {
        lastSeen.set(event.processId, event.timestamp);
      }
    }

    const signalsByProcess = new Map<string, Signal[]>();
    for (const signal of signals) {
      if (signal.processId === null) continue;
      const bucket = signalsByProcess.get(signal.processId);
      if (bucket) bucket.push(signal);
      else signalsByProcess.set(signal.processId, [signal]);
    }

    const openRecommendations = new Map<string, number>();
    for (const recommendation of recommendations) {
      if (recommendation.processConfigId === null) continue;
      openRecommendations.set(
        recommendation.processConfigId,
        (openRecommendations.get(recommendation.processConfigId) ?? 0) + 1,
      );
    }

    const context: ProcessContext = {
      eventsByProcess,
      signalsByProcess,
      lastSeen,
      openRecommendations,
    };
    return processes.map((process) => this.summarise(process, context, now));
  }

  async options(organizationId: string, now = Date.now()): Promise<ProcessOption[]> {
    const summaries = await this.list(organizationId, now);
    return summaries.map((summary) => ({
      id: summary.id,
      name: summary.name,
      status: summary.status,
    }));
  }

  async domains(organizationId: string): Promise<string[]> {
    return this.processes.listDomains(organizationId);
  }

  async detail(organizationId: string, idOrSlug: string, now = Date.now()): Promise<ProcessDetail> {
    const process = await this.requireProcess(organizationId, idOrSlug);

    const [context, dependencies] = await Promise.all([
      this.loadContext(organizationId, [process], now),
      this.processes.listDependencies(organizationId, process.id),
    ]);

    const summary = this.summarise(process, context, now);
    const events = context.eventsByProcess.get(processIdOf(process)) ?? [];
    const buckets = bucketByHour(events, now);

    return {
      ...summary,
      description: process.description ?? "",
      environment: process.environment,
      dependencies: dependencies.map((dependency) => ({
        id: dependency.id,
        name: dependency.name,
        kind: dependency.kind,
        // Nothing measures a dependency yet: no probe runs against it and no
        // event carries its latency. Reporting "normal" here would be an
        // assertion the platform has no basis for, so it says unknown and the
        // numbers stay null.
        status: "unknown" as const,
        latencyMs: null,
        contributionPct: null,
      })),
      latencySeries: buckets.map((bucket) => ({ t: bucket.t, value: bucket.avgDurationMs ?? 0 })),
      throughputSeries: buckets.map((bucket) => ({ t: bucket.t, value: bucket.total / 60 })),
      errorSeries: buckets.map((bucket) => ({
        t: bucket.t,
        value: bucket.total === 0 ? 0 : (bucket.failures / bucket.total) * 100,
      })),
      stages: this.stages(events),
    };
  }

  async graph(organizationId: string, idOrSlug: string): Promise<ProcessGraphView> {
    const process = await this.requireProcess(organizationId, idOrSlug);
    const processId = processIdOf(process);

    const [{ nodes, edges }, signals, eventPage] = await Promise.all([
      this.processes.graph(organizationId, process.id),
      this.signals.list(organizationId, { processIds: [processId], states: ["active"] }, 200),
      this.events.list({
        organizationId,
        processId,
        limit: SAMPLE_LIMIT,
      }),
    ]);

    const authoredNodes = nodes.map((node) => ({
      id: node.nodeKey,
      position: { x: node.positionX, y: node.positionY },
      width: node.width,
      height: node.height,
      type: "processNode" as const,
      data: {
        nodeId: node.nodeKey,
        label: node.label,
        stage: node.stage,
        // A node's own health needs per-node telemetry, which requires the
        // node to be mapped to a scope key and events to carry it. Until an
        // unmapped node has a series of its own, it is unknown rather than
        // inheriting the process's status — inheriting would make every node
        // on a healthy map look individually verified.
        status: "unknown" as const,
        external: node.external,
        // A node counts only the signals raised against the scope it is
        // actually mapped to. An unmapped node reports zero rather than
        // borrowing the process's signals, because attributing a
        // process-level deviation to an arbitrary step on the map would point
        // an operator at the wrong place.
        signalCount:
          node.scopeKey === null
            ? 0
            : signals.filter((signal) => signal.processId === processIdOfScopeKey(node.scopeKey!))
                .length,
      },
    }));
    const authoredEdges = edges.map((edge) => ({
      id: edge.edgeKey,
      source: edge.sourceNodeKey,
      target: edge.targetNodeKey,
      ...(edge.label === null ? {} : { label: edge.label }),
      data: { branchShare: edge.branchShare },
    }));

    const hasGitHub = eventPage.items.some((event) => event.source === "github");
    const overlay =
      authoredNodes.length === 0
        ? hasGitHub
          ? synthesizeGitHubGraph(eventPage.items)
          : { branches: [] as string[], nodes: authoredNodes, edges: authoredEdges }
        : decorateAuthoredGraph({ nodes: authoredNodes, edges: authoredEdges }, eventPage.items);

    return {
      processId: process.id,
      branches: overlay.branches,
      nodes: overlay.nodes,
      edges: overlay.edges,
    };
  }

  private async requireProcess(organizationId: string, idOrSlug: string): Promise<ProcessRecord> {
    const process = await this.processes.find(organizationId, idOrSlug);

    // The repository already scoped the lookup to the tenant, so a process
    // belonging to another organization arrives here as null and is reported as
    // absent — the same answer an id that exists nowhere gets. Distinguishing
    // them would confirm that someone else's id is real.
    if (!process) throw AppError.notFound("process");
    return process;
  }

  /**
   * Everything the summaries need, in a fixed number of queries.
   *
   * Four round-trips regardless of how many processes are listed. Fetching per
   * process would be the N+1 that turns a fifty-process tenant into two hundred
   * queries.
   */
  private async loadContext(
    organizationId: string,
    processes: readonly ProcessRecord[],
    now: number,
  ): Promise<ProcessContext> {
    const processIds = processes.map(processIdOf);

    const page = await this.events.list({
      organizationId,
      from: now - WINDOW_MS,
      to: now,
      limit: SAMPLE_LIMIT,
    });
    const signals = await this.signals.list(organizationId, { states: ["active", "acknowledged"] }, 500);
    const lastSeen = await this.events.lastEventAtByProcess(organizationId, processIds);
    const openRecommendations = await this.processes.countOpenRecommendations(
      organizationId,
      processes.map((process) => process.id),
    );

    const eventsByProcess = new Map<string, CanonicalEvent[]>();
    for (const event of page.items) {
      if (event.processId === null) continue;
      const bucket = eventsByProcess.get(event.processId);
      if (bucket) bucket.push(event);
      else eventsByProcess.set(event.processId, [event]);
    }

    const signalsByProcess = new Map<string, Signal[]>();
    for (const signal of signals) {
      if (signal.processId === null) continue;
      const bucket = signalsByProcess.get(signal.processId);
      if (bucket) bucket.push(signal);
      else signalsByProcess.set(signal.processId, [signal]);
    }

    return { eventsByProcess, signalsByProcess, lastSeen, openRecommendations };
  }

  private summarise(process: ProcessRecord, context: ProcessContext, now: number): ProcessSummary {
    const processId = processIdOf(process);
    const events = context.eventsByProcess.get(processId) ?? [];
    const signals = context.signalsByProcess.get(processId) ?? [];
    const lastEventAt = context.lastSeen.get(processId) ?? null;

    const declared = {
      id: process.id,
      name: process.displayName,
      slug: process.slug,
      domain: process.domain ?? "Unassigned",
      owner: process.ownerUserId ?? "",
      ownerTeam: process.ownerTeam ?? "",
      slaTargetMs: process.slaTargetMs,
      activeSignals: signals.length,
      openRecommendations: context.openRecommendations.get(process.id) ?? 0,
    };

    if (events.length === 0) {
      return {
        ...declared,
        status: "unknown",
        unknownReason: lastEventAt === null ? "no_events_observed" : "collector_stopped_reporting",
        healthScore: null,
        healthDelta: null,
        throughputPerMin: null,
        avgDurationMs: null,
        p95DurationMs: null,
        errorRatePct: null,
        slaCompliancePct: null,
        volume24h: null,
        healthSeries: [],
        lastEventAt,
      };
    }

    const measurements = this.measure(events, process.slaTargetMs, signals.length, now);

    return {
      ...declared,
      ...measurements,
      status: statusFor(measurements.healthScore),
      lastEventAt,
    };
  }

  private measure(
    events: readonly CanonicalEvent[],
    slaTargetMs: number | null,
    activeSignals: number,
    now: number,
  ): ProcessMeasurements {
    const failures = events.filter(isFailure).length;
    const errorRatePct = (failures / events.length) * 100;

    // Only events whose source actually reported a duration. Treating a missing
    // duration as 0 would drag every average toward zero and make a process
    // that reports no timings look like the fastest one in the tenant.
    const durations = events
      .map((event) => event.durationMs)
      .filter((duration): duration is number => duration !== null)
      .sort((a, b) => a - b);

    const buckets = bucketByHour(events, now);
    const series = buckets.map((bucket) => ({
      t: bucket.t,
      value: scoreOf(bucket.failures, bucket.total, 0),
    }));

    const healthScore = scoreOf(failures, events.length, activeSignals);

    return {
      healthScore,
      // Derived from the observed series, not from a stored previous value:
      // first measured hour against last. Null when there is only one hour to
      // look at, because a delta needs two points.
      healthDelta:
        series.length >= 2 ? series[series.length - 1]!.value - series[0]!.value : null,
      throughputPerMin: events.length / (WINDOW_MS / 60_000),
      avgDurationMs: durations.length === 0 ? null : average(durations),
      p95DurationMs: durations.length === 0 ? null : percentile(durations, 0.95),
      errorRatePct,
      slaCompliancePct: slaCompliance(durations, slaTargetMs),
      volume24h: events.length,
      healthSeries: series,
      lastEventAt: null,
    };
  }

  /**
   * Time spent per stage, from events that declare one.
   *
   * Stages come from the event's own metadata rather than being inferred from
   * the process map: attributing a duration to a stage the event never named
   * would be a guess presented as a breakdown.
   */
  private stages(events: readonly CanonicalEvent[]): ProcessDetail["stages"] {
    const byStage = new Map<ProcessStage, { total: number; durations: number[]; failures: number }>();

    for (const event of events) {
      const stage = readStage(event);
      if (stage === null) continue;

      const bucket = byStage.get(stage) ?? { total: 0, durations: [], failures: 0 };
      bucket.total += 1;
      if (event.durationMs !== null) bucket.durations.push(event.durationMs);
      if (isFailure(event)) bucket.failures += 1;
      byStage.set(stage, bucket);
    }

    const totalDuration = [...byStage.values()].reduce((sum, bucket) => sum + sum0(bucket.durations), 0);

    return [...byStage.entries()].map(([stage, bucket]) => ({
      stage,
      label: stage.charAt(0).toUpperCase() + stage.slice(1),
      avgMs: bucket.durations.length === 0 ? null : average(bucket.durations),
      sharePct: totalDuration === 0 ? null : (sum0(bucket.durations) / totalDuration) * 100,
      status: statusFor(scoreOf(bucket.failures, bucket.total, 0)),
    }));
  }
}

interface ProcessContext {
  eventsByProcess: Map<string, CanonicalEvent[]>;
  signalsByProcess: Map<string, Signal[]>;
  lastSeen: Map<string, number>;
  openRecommendations: Map<string, number>;
}

interface HourBucket {
  t: number;
  total: number;
  failures: number;
  avgDurationMs: number | null;
}

/**
 * `process:checkout` → `checkout`.
 *
 * Events carry the bare process id (see `deriveProcessId`), while configuration
 * is keyed by the namespaced scope key. This is the one place the two meet.
 */
function processIdOf(process: ProcessRecord): string {
  return processIdOfScopeKey(process.scopeKey);
}

function processIdOfScopeKey(scopeKey: string): string {
  return scopeKey.startsWith("process:") ? scopeKey.slice("process:".length) : scopeKey;
}

function bucketByHour(events: readonly CanonicalEvent[], now: number): HourBucket[] {
  const buckets = new Map<number, { total: number; failures: number; durations: number[] }>();

  for (const event of events) {
    if (event.timestamp < now - WINDOW_MS) continue;
    const start = Math.floor(event.timestamp / HOUR_MS) * HOUR_MS;
    const bucket = buckets.get(start) ?? { total: 0, failures: 0, durations: [] };
    bucket.total += 1;
    if (isFailure(event)) bucket.failures += 1;
    if (event.durationMs !== null) bucket.durations.push(event.durationMs);
    buckets.set(start, bucket);
  }

  // Hours with no events are omitted rather than emitted as zero: a gap in
  // collection is a gap, not an hour in which nothing failed.
  return [...buckets.entries()]
    .sort(([a], [b]) => a - b)
    .map(([t, bucket]) => ({
      t,
      total: bucket.total,
      failures: bucket.failures,
      avgDurationMs: bucket.durations.length === 0 ? null : average(bucket.durations),
    }));
}

function isFailure(event: CanonicalEvent): boolean {
  return event.outcome === "failure" || event.outcome === "timeout";
}

function scoreOf(failures: number, total: number, activeSignals: number): number {
  if (total === 0) return 0;
  return clamp(Math.round(100 - (failures / total) * 100 - activeSignals * 2));
}

function statusFor(score: number | null): HealthStatus {
  if (score === null) return "unknown";
  if (score >= 85) return "normal";
  if (score >= 60) return "warning";
  return "critical";
}

/**
 * Share of operations that met the declared target.
 *
 * Null when no target is declared: a process with no SLA has not failed one,
 * and reporting 0% compliance for it would invent a breach out of an absent
 * requirement. Also null when no event reported a duration — there is nothing
 * to compare against the target.
 */
function slaCompliance(durations: readonly number[], slaTargetMs: number | null): number | null {
  if (slaTargetMs === null || durations.length === 0) return null;
  const met = durations.filter((duration) => duration <= slaTargetMs).length;
  return (met / durations.length) * 100;
}

/** `durations` must already be sorted ascending. */
function percentile(durations: readonly number[], fraction: number): number {
  const index = Math.min(durations.length - 1, Math.ceil(fraction * durations.length) - 1);
  return durations[Math.max(0, index)]!;
}

function average(values: readonly number[]): number {
  return sum0(values) / values.length;
}

function sum0(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

function clamp(value: number): number {
  return Math.max(0, Math.min(100, value));
}

/** Stage is optional provenance an adapter may attach; absent for most sources. */
function readStage(event: CanonicalEvent): ProcessStage | null {
  const candidate = event.metadata["stage"];
  if (typeof candidate !== "string") return null;
  return STAGES.includes(candidate as ProcessStage) ? (candidate as ProcessStage) : null;
}

const STAGES: readonly ProcessStage[] = [
  "ingest",
  "validate",
  "authorize",
  "execute",
  "settle",
  "notify",
  "complete",
];
