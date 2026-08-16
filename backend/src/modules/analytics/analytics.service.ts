import { Inject, Injectable } from "@nestjs/common";

import {
  buildProcessDetail,
  buildProcessSummaries,
  type ProcessInputs,
} from "../../domain/analytics/processes";
import type { CanonicalEvent } from "../../domain/events/canonical-event";
import type { Signal } from "../../domain/signals/signal";
import {
  EVENT_REPOSITORY,
  PROCESS_CONFIG_REPOSITORY,
  SIGNAL_REPOSITORY,
  type EventRepository,
  type ProcessConfigRepository,
  type SignalRepository,
} from "../../ports";
import type { TimeWindow } from "./window";

/**
 * Loads the inputs every derived read model is built from.
 *
 * The controllers below it own HTTP concerns and nothing else; the arithmetic
 * lives in `domain/analytics`, which is pure and therefore testable without a
 * request. This service is the only thing that knows both.
 *
 * **Open signals are capped.** `SIGNAL_CAP` bounds what any single request can
 * pull, matching the ceiling the signals list endpoint already enforces. A
 * tenant with more open signals than this gets its most severe ones — which is
 * the set that drives every number here anyway.
 */
const SIGNAL_CAP = 200;

@Injectable()
export class AnalyticsService {
  constructor(
    @Inject(EVENT_REPOSITORY) private readonly events: EventRepository,
    @Inject(SIGNAL_REPOSITORY) private readonly signals: SignalRepository,
    @Inject(PROCESS_CONFIG_REPOSITORY) private readonly configs: ProcessConfigRepository,
  ) {}

  /**
   * Everything the process, overview and search read models need, loaded once.
   *
   * The current and preceding windows are fetched in parallel because the second
   * exists only to compute deltas — making it wait on the first would double the
   * latency of every dashboard load for no ordering benefit.
   */
  async load(organizationId: string, window: TimeWindow): Promise<ProcessInputs> {
    const [events, previousEvents, signals, configs] = await Promise.all([
      this.events.findInWindow(organizationId, window.from, window.to),
      this.events.findInWindow(organizationId, window.previousFrom, window.from),
      this.signals.list(organizationId, {}, SIGNAL_CAP),
      this.configs.list(organizationId),
    ]);

    return {
      configs,
      events,
      previousEvents,
      signals,
      windowStartMs: window.from,
      windowEndMs: window.to,
    };
  }

  async summaries(organizationId: string, window: TimeWindow) {
    return buildProcessSummaries(await this.load(organizationId, window));
  }

  async detail(organizationId: string, processId: string, window: TimeWindow) {
    const inputs = await this.load(organizationId, window);
    return buildProcessDetail({ ...inputs, processId });
  }

  /** Events in the window, for endpoints that aggregate rather than paginate. */
  async windowEvents(organizationId: string, window: TimeWindow): Promise<CanonicalEvent[]> {
    return this.events.findInWindow(organizationId, window.from, window.to);
  }

  async openSignals(organizationId: string): Promise<Signal[]> {
    return this.signals.list(organizationId, { states: ["active", "acknowledged"] }, SIGNAL_CAP);
  }
}
