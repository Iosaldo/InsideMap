import { Inject, Injectable, Logger, Optional } from "@nestjs/common";

import { DetectionEngine, type ImpactBasis } from "../../domain/detection/engine";
import { runWithOrganizationRls } from "../../infrastructure/prisma/rls-context";
import { buildDetectionWindow } from "../../domain/detection/window";
import { scopeLabelFor } from "../../domain/processes/correlation";
import {
  BASELINE_STORE,
  CLOCK,
  CONDITION_STORE,
  DETECTION_WINDOW_EVENT_LIMIT,
  EVENT_REPOSITORY,
  PROCESS_CONFIG_REPOSITORY,
  SIGNAL_REPOSITORY,
  type BaselineStore,
  type Clock,
  type ConditionRecord,
  type ConditionStore,
  type EventRepository,
  type ProcessConfigRepository,
  type SignalRepository,
} from "../../ports";
import type { ProcessingStatus } from "../../domain/events/canonical-event";
import type { EventQueuedMessage } from "../ingestion/ingestion.service";
import type { Signal } from "../../domain/signals/signal";
import { SignalDispatcherService } from "./signal-dispatcher.service";
import { AiChangeCorrelatorService } from "../ai-changes/ai-change-correlator.service";

/**
 * Turns a queued event into signals.
 *
 * The unit of work is a *window*, not an event. A single event says almost
 * nothing — a rate needs a denominator and a percentile needs a distribution —
 * so an arriving event triggers re-evaluation of the window it belongs to.
 */

/** How much history each evaluation considers. */
export const DETECTION_WINDOW_MS = 5 * 60_000;

/** Trailing period over which repeat occurrences are counted. */
const RECURRENCE_LOOKBACK_MS = 30 * 24 * 3_600_000;

export interface ScopeConfiguration {
  businessImpact: number;
  slaTargetMs: number | null;
  impactBasis: ImpactBasis;
  processName: string;
  /**
   * How much history this scope's evaluation considers.
   *
   * Per scope rather than global because the right window is a property of the
   * traffic. Five minutes says something meaningful about a payment stream and
   * nothing at all about a CI pipeline, which produces a handful of runs an hour
   * and would present an empty window on almost every evaluation.
   */
  detectionWindowMs: number;
}

/**
 * Per-scope configuration.
 *
 * Business impact and monetary cost are organizational facts the platform
 * cannot observe, so they are configured rather than guessed. The defaults are
 * deliberately conservative: a mid-range impact weight and *no* cost basis, so
 * an unconfigured process produces operational statements and no invented
 * currency figures.
 */
export const DEFAULT_SCOPE_CONFIGURATION: ScopeConfiguration = Object.freeze({
  businessImpact: 0.5,
  slaTargetMs: null,
  impactBasis: { costPerFailedOperation: null, currency: "EUR" as const },
  processName: "Unmapped",
  detectionWindowMs: DETECTION_WINDOW_MS,
});

export interface ProcessingOutcome {
  evaluated: boolean;
  signalsWritten: number;
  signalsResolved: number;
}

/**
 * How long a loaded process configuration is trusted before it is read again.
 *
 * Configuration changes rarely and is read on the hot path of every evaluation,
 * so it is cached. A minute is short enough that an operator who corrects a cost
 * basis sees it take effect while they are still looking at the screen, and long
 * enough that a burst of events does not become a burst of identical queries.
 */
const SCOPE_CONFIG_TTL_MS = 60_000;

interface CachedScopeConfiguration {
  config: ScopeConfiguration;
  loadedAt: number;
}

@Injectable()
export class ProcessingService {
  private readonly logger = new Logger(ProcessingService.name);

  /** Per-scope settings, loaded from the organization's configuration. */
  private readonly scopeConfig = new Map<string, CachedScopeConfiguration>();

  constructor(
    private readonly engine: DetectionEngine,
    @Inject(EVENT_REPOSITORY) private readonly events: EventRepository,
    @Inject(SIGNAL_REPOSITORY) private readonly signals: SignalRepository,
    @Inject(BASELINE_STORE) private readonly baselines: BaselineStore,
    @Inject(CONDITION_STORE) private readonly conditions: ConditionStore,
    @Inject(PROCESS_CONFIG_REPOSITORY) private readonly processConfigs: ProcessConfigRepository,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly dispatcher: SignalDispatcherService,
    @Optional() private readonly aiChanges?: AiChangeCorrelatorService,
  ) {}

  /** Overrides what the repository would return. Used by tests and seeds. */
  configureScope(organizationId: string, scopeKey: string, config: ScopeConfiguration): void {
    this.scopeConfig.set(`${organizationId}|${scopeKey}`, {
      config,
      loadedAt: Number.POSITIVE_INFINITY,
    });
  }

  /**
   * Resolves what the organization declared about a scope.
   *
   * Until this existed, `process_configs` was written by the seed and read by
   * nobody: every signal was scored with the default weight and reported no
   * currency figure, even for a process whose cost per failure was configured.
   * An unconfigured scope still gets the conservative defaults — that part was
   * always correct and is what keeps invented money out of the product.
   */
  private async resolveScopeConfiguration(
    organizationId: string,
    scopeKey: string,
  ): Promise<ScopeConfiguration> {
    const key = `${organizationId}|${scopeKey}`;
    const now = this.clock.now();
    const cached = this.scopeConfig.get(key);
    if (cached && now - cached.loadedAt < SCOPE_CONFIG_TTL_MS) return cached.config;

    let config = DEFAULT_SCOPE_CONFIGURATION;
    try {
      const record = await this.processConfigs.findByScopeKey(organizationId, scopeKey);
      if (record) {
        config = {
          businessImpact: record.businessImpact,
          slaTargetMs: record.slaTargetMs,
          impactBasis: {
            costPerFailedOperation: record.costPerFailure,
            currency: record.currency,
          },
          processName: record.displayName,
          detectionWindowMs: record.detectionWindowMs ?? DETECTION_WINDOW_MS,
        };
      }
    } catch (error) {
      // Detection must not stop because a configuration lookup failed. Falling
      // back to the defaults under-reports impact, which is the safe direction.
      this.logger.warn({ error, organizationId, scopeKey }, "Process configuration unreadable");
    }

    this.scopeConfig.set(key, { config, loadedAt: now });
    return config;
  }

  /**
   * `deliveryCount` is the stream's redelivery counter. First delivery may only
   * claim `pending`. A redelivery may reclaim `processing` (crash) or `failed`
   * (retry). Already `processed` / `duplicate` is always a skip.
   */
  async handle(message: EventQueuedMessage, deliveryCount = 1): Promise<ProcessingOutcome> {
    // The consumer has no user session. Scope every query to this event's
    // organization via app.organization_id in the same transaction (see
    // enableRls). Never rls_bypass — insidemap_app has no BYPASSRLS.
    return runWithOrganizationRls(message.organizationId, () =>
      this.handleInScope(message, deliveryCount),
    );
  }

  private async handleInScope(
    message: EventQueuedMessage,
    deliveryCount: number,
  ): Promise<ProcessingOutcome> {
    const event = await this.events.findById(message.organizationId, message.eventId);

    if (!event) {
      // The event was published but is not readable — a genuine inconsistency.
      // Reported so the worker can dead-letter rather than retry forever.
      this.logger.warn({ ...message }, "Queued event not found");
      return { evaluated: false, signalsWritten: 0, signalsResolved: 0 };
    }

    if (event.processingStatus === "processed" || event.processingStatus === "duplicate") {
      this.logger.debug({ ...message, status: event.processingStatus }, "Skipping already-handled event");
      return { evaluated: false, signalsWritten: 0, signalsResolved: 0 };
    }

    const from: ProcessingStatus[] = ["pending"];
    if (deliveryCount > 1) {
      from.push("processing", "failed");
    }

    const claimed = await this.events.claimForProcessing(event.organizationId, event.id, from);
    if (!claimed) {
      // Another consumer won the pending→processing transition, or the status
      // is not one this delivery is allowed to reclaim.
      this.logger.debug({ ...message, status: event.processingStatus }, "Skipping event that is no longer claimable");
      return { evaluated: false, signalsWritten: 0, signalsResolved: 0 };
    }

    try {
      // Correlation is tenant-scoped by the caller (`runWithOrganizationRls`).
      // It must not be able to fail the statistical detectors.
      await this.aiChanges?.observe(event);
      const outcome = await this.evaluateWindow(message.organizationId, message.scopeKey, event.processId);
      await this.events.markProcessingStatus(event.organizationId, event.id, "processed");
      return outcome;
    } catch (error) {
      await this.events.markProcessingStatus(event.organizationId, event.id, "failed");
      throw error;
    }
  }

  private async evaluateWindow(
    organizationId: string,
    scopeKey: string,
    processId: string | null,
  ): Promise<ProcessingOutcome> {
    const now = this.clock.now();

    // Resolved before the query, not after: the configuration decides how much
    // history to ask for. It is cached per scope, so this costs nothing on the
    // common path.
    const config = await this.resolveScopeConfiguration(organizationId, scopeKey);
    const windowStartMs = now - config.detectionWindowMs;

    const events = await this.events.findInWindow(
      organizationId,
      windowStartMs,
      now,
      processId,
    );

    if (events.length >= DETECTION_WINDOW_EVENT_LIMIT) {
      this.logger.warn(
        { organizationId, scopeKey, count: events.length, cap: DETECTION_WINDOW_EVENT_LIMIT },
        "Detection window truncated to the most recent events",
      );
    }

    if (events.length === 0) {
      return { evaluated: false, signalsWritten: 0, signalsResolved: 0 };
    }

    const first = events[0];
    const window = buildDetectionWindow({
      organizationId,
      scopeKey,
      scopeLabel:
        config.processName !== DEFAULT_SCOPE_CONFIGURATION.processName
          ? config.processName
          : first
            ? scopeLabelFor(first)
            : scopeKey,
      processId,
      events,
      windowStartMs,
      windowEndMs: now,
    });

    const [baselines, openSignals] = await Promise.all([
      this.baselines.load(organizationId, scopeKey),
      this.signals.findOpenByScope(organizationId, scopeKey),
    ]);

    const knownFingerprints = new Set<string>(openSignals.map((signal) => signal.fingerprint));
    // Conditions may exist for findings that have not yet produced a signal
    // (a sustain gate in progress), so candidate fingerprints are derived from
    // the detectors themselves, not only from open signals.
    for (const fingerprint of this.candidateFingerprints(scopeKey)) {
      knownFingerprints.add(fingerprint);
    }

    const conditions = await this.conditions.load(organizationId, [...knownFingerprints]);
    const recurrenceCounts = await this.loadRecurrence(
      organizationId,
      [...knownFingerprints],
      now - RECURRENCE_LOOKBACK_MS,
    );

    const result = this.engine.evaluate({
      window,
      baselines,
      conditions,
      openSignals,
      recurrenceCounts,
      businessImpact: config.businessImpact,
      slaTargetMs: config.slaTargetMs,
      impactBasis: config.impactBasis,
      processName: window.scopeLabel,
      now,
    });

    await this.persist(organizationId, result.signals, result.resolvedSignals, result);

    // After persistence, never before: nobody should be told about a signal that
    // failed to store, and this must not be able to fail the evaluation that
    // produced it. Only newly raised signals are announced — a resolution is not
    // an alert, and re-announcing an ongoing one on every event would be worse
    // than silence.
    await this.dispatcher.announce(result.signals);

    return {
      evaluated: true,
      signalsWritten: result.signals.length,
      signalsResolved: result.resolvedSignals.length,
    };
  }

  private async persist(
    organizationId: string,
    signals: Signal[],
    resolved: Signal[],
    result: {
      baselines: Parameters<BaselineStore["save"]>[0];
      conditions: ConditionRecord[];
      clearedFingerprints: string[];
    },
  ): Promise<void> {
    for (const signal of [...signals, ...resolved]) {
      await this.signals.upsertByFingerprint(signal);
    }

    await this.baselines.save(result.baselines);
    await this.conditions.save(result.conditions);
    if (result.clearedFingerprints.length > 0) {
      await this.conditions.clear(organizationId, result.clearedFingerprints);
    }
  }

  private async loadRecurrence(
    organizationId: string,
    fingerprints: readonly string[],
    since: number,
  ): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    for (const fingerprint of fingerprints) {
      counts.set(
        fingerprint,
        await this.signals.countRecurrence(organizationId, fingerprint, since),
      );
    }
    return counts;
  }

  /** Fingerprints every registered detector could produce for this scope. */
  private candidateFingerprints(scopeKey: string): string[] {
    return this.engine.detectorNames.map((name) => `${name}:${scopeKey}`);
  }
}
