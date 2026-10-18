import { Inject, Injectable, Logger } from "@nestjs/common";

import { AppError } from "../../../common/errors/app-error";
import { AppConfigService } from "../../../config/config.service";
import type { CanonicalEvent } from "../../../domain/events/canonical-event";
import {
  EVENT_REPOSITORY,
  ID_GENERATOR,
  ML_PREDICTION_REPOSITORY,
  PROCESS_REPOSITORY,
  type EventRepository,
  type IdGenerator,
  type MlPredictionKind,
  type MlPredictionRecord,
  type MlPredictionRepository,
  type ProcessRepository,
} from "../../../ports";
import { MlClient } from "./ml.client";
import type {
  MlAnomalyResponse,
  MlConformanceResponse,
  MlEventPayload,
  MlForecastResponse,
  MlSlaRiskResponse,
} from "./ml.types";

/**
 * Orchestrates the predictive layer: pulls recent events from the Node-side
 * event repository, ships them to the Python ML service, and persists the
 * answer as an immutable snapshot the AI agent and the dashboard can both
 * read.
 *
 * Four distinct refresh methods rather than one umbrella call, so the Node
 * side can decide which model to re-run on which schedule (SLA risk should
 * refresh hourly per process; the whole-org forecast every six hours; and
 * so on). A single-refresh batch would hide these cadences.
 */

const WINDOW_MS = 24 * 60 * 60 * 1000;

export interface MlHealthReport {
  enabled: boolean;
  available: boolean;
  baseUrl: string;
  detail?: string;
  models: Array<{ name: string; version: string; framework: string; frameworkVersion: string }>;
}

@Injectable()
export class MlService {
  private readonly logger = new Logger(MlService.name);
  private readonly refreshEventLimit: number;

  constructor(
    private readonly client: MlClient,
    private readonly config: AppConfigService,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    @Inject(ML_PREDICTION_REPOSITORY) private readonly predictions: MlPredictionRepository,
    @Inject(EVENT_REPOSITORY) private readonly events: EventRepository,
    @Inject(PROCESS_REPOSITORY) private readonly processes: ProcessRepository,
  ) {
    this.refreshEventLimit = config.get("ML_REFRESH_EVENT_LIMIT");
  }

  isEnabled(): boolean {
    return this.client.isEnabled();
  }

  async health(): Promise<MlHealthReport> {
    const probe = await this.client.probe();
    return {
      enabled: this.client.isEnabled(),
      available: probe.available,
      baseUrl: probe.baseUrl,
      ...(probe.detail !== undefined ? { detail: probe.detail } : {}),
      models: (probe.models ?? []).map((model) => ({
        name: model.name,
        version: model.version,
        framework: model.framework,
        frameworkVersion: model.frameworkVersion,
      })),
    };
  }

  async refreshSlaRisk(
    organizationId: string,
    processId: string,
    options: { now?: number; slaTargetMs?: number | null } = {},
  ): Promise<MlPredictionRecord> {
    this.ensureEnabled();
    const now = options.now ?? Date.now();
    const events = await this.loadEvents(organizationId, now, processId);
    if (events.length === 0) {
      throw AppError.validation(
        "No events in the lookback window for this process",
        "Cannot score SLA risk without any observed cases.",
      );
    }

    // Honour an explicit null (no SLA declared) by looking at the process
    // configuration; a stored target overrides, and the agent can still
    // choose to request a different target via the write endpoint later.
    let slaTargetMs = options.slaTargetMs ?? null;
    if (slaTargetMs === undefined || slaTargetMs === null) {
      const process = await this.processes.find(organizationId, processId);
      slaTargetMs = process?.slaTargetMs ?? null;
    }

    const response = await this.client.slaRisk({
      organizationId,
      processId,
      slaTargetMs,
      nowMs: now,
      events: events.map(toMlEvent),
    });

    return this.persist(
      organizationId,
      processId,
      "sla-risk",
      response,
      summariseSlaRisk(response),
    );
  }

  async refreshAnomalies(
    organizationId: string,
    bucketMinutes = 60,
    options: { now?: number } = {},
  ): Promise<MlPredictionRecord> {
    this.ensureEnabled();
    const now = options.now ?? Date.now();
    const events = await this.loadEvents(organizationId, now);
    if (events.length === 0) {
      throw AppError.validation("No events in the lookback window to detect anomalies against");
    }

    const response = await this.client.anomalies({
      organizationId,
      bucketMinutes,
      events: events.map(toMlEvent),
    });

    return this.persist(
      organizationId,
      null,
      "anomaly-series",
      response,
      summariseAnomalies(response),
    );
  }

  async refreshForecast(
    organizationId: string,
    bucketMinutes = 60,
    horizonBuckets = 12,
    options: { now?: number } = {},
  ): Promise<MlPredictionRecord> {
    this.ensureEnabled();
    const now = options.now ?? Date.now();
    const events = await this.loadEvents(organizationId, now);
    if (events.length === 0) {
      throw AppError.validation("No events in the lookback window to forecast from");
    }

    const response = await this.client.forecast({
      organizationId,
      bucketMinutes,
      horizonBuckets,
      events: events.map(toMlEvent),
    });

    return this.persist(organizationId, null, "forecast", response, summariseForecast(response));
  }

  async refreshConformance(
    organizationId: string,
    processId: string,
    options: { now?: number } = {},
  ): Promise<MlPredictionRecord> {
    this.ensureEnabled();
    const now = options.now ?? Date.now();
    const events = await this.loadEvents(organizationId, now, processId);
    if (events.length === 0) {
      throw AppError.validation("No events for this process in the lookback window");
    }

    const response = await this.client.conformance({
      organizationId,
      processId,
      events: events.map(toMlEvent),
    });

    return this.persist(
      organizationId,
      processId,
      "conformance",
      response,
      summariseConformance(response),
    );
  }

  async latest(
    organizationId: string,
    kind: MlPredictionKind,
    processId?: string | null,
  ): Promise<MlPredictionRecord | null> {
    this.ensureEnabled();
    return this.predictions.latest(organizationId, kind, processId);
  }

  async list(
    organizationId: string,
    options: { kinds?: readonly MlPredictionKind[]; processId?: string | null; limit?: number } = {},
  ): Promise<MlPredictionRecord[]> {
    this.ensureEnabled();
    return this.predictions.list({
      organizationId,
      ...(options.kinds ? { kinds: options.kinds } : {}),
      ...(options.processId !== undefined ? { processId: options.processId } : {}),
      limit: Math.max(1, Math.min(100, options.limit ?? 20)),
    });
  }

  private async persist(
    organizationId: string,
    processId: string | null,
    kind: MlPredictionKind,
    response:
      | MlSlaRiskResponse
      | MlAnomalyResponse
      | MlForecastResponse
      | MlConformanceResponse,
    summary: string,
  ): Promise<MlPredictionRecord> {
    return this.predictions.insert({
      id: this.ids.generate("mlp"),
      organizationId,
      processId,
      kind,
      computedAt: Date.now(),
      // Cast through unknown because the typed response is wider than the
      // Record<string, unknown> the repository takes — the repository is
      // intentionally agnostic about payload shape so Phase 4 can evolve
      // the ML contract without a schema migration.
      payload: response as unknown as Record<string, unknown>,
      modelName: response.model.name,
      modelVersion: response.model.version,
      modelFramework: response.model.framework,
      dataFingerprint: response.model.dataFingerprint,
      summary,
    });
  }

  private async loadEvents(
    organizationId: string,
    now: number,
    processId?: string,
  ): Promise<CanonicalEvent[]> {
    const page = await this.events.list({
      organizationId,
      from: now - WINDOW_MS,
      to: now,
      ...(processId !== undefined ? { processId } : {}),
      limit: this.refreshEventLimit,
    });
    return page.items;
  }

  private ensureEnabled(): void {
    if (!this.client.isEnabled()) {
      throw AppError.dependencyUnavailable(
        "ML service is disabled. Set ML_ENABLED=true and ensure the Python ml-service is reachable.",
      );
    }
  }
}

function toMlEvent(event: CanonicalEvent): MlEventPayload {
  return {
    id: event.id,
    organizationId: event.organizationId,
    processId: event.processId,
    correlationId: event.correlationId,
    eventType: event.eventType,
    outcome: event.outcome,
    timestamp: event.timestamp,
    durationMs: event.durationMs,
  };
}

function summariseSlaRisk(response: MlSlaRiskResponse): string {
  const flagged = response.cases.filter((c) => c.risk >= 0.5).length;
  const pct = (response.aggregateRisk * 100).toFixed(0);
  return `${flagged} of ${response.cases.length} open cases are at risk of SLA breach (aggregate ${pct}%).`;
}

function summariseAnomalies(response: MlAnomalyResponse): string {
  const flagged = response.points.filter((p) => p.isAnomaly).length;
  return `${flagged} anomal${flagged === 1 ? "y" : "ies"} detected across ${response.points.length} ${response.bucketMinutes}-minute buckets.`;
}

function summariseForecast(response: MlForecastResponse): string {
  if (response.points.length === 0) return "Forecast returned no points.";
  const total = response.points.reduce((sum, point) => sum + point.forecast, 0);
  const average = total / response.points.length;
  return `Mean forecast across ${response.points.length} buckets: ${average.toFixed(1)} events per ${response.bucketMinutes} minutes.`;
}

function summariseConformance(response: MlConformanceResponse): string {
  return (
    `${response.distinctVariants} variant(s) across ${response.totalCases} cases; ` +
    `reference variant covers ${(response.referenceSupport * 100).toFixed(0)}% of cases, ` +
    `overall conformance ${(response.conformanceScore * 100).toFixed(0)}%.`
  );
}
