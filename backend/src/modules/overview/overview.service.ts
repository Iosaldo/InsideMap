import { Inject, Injectable } from "@nestjs/common";

import {
  EVENT_REPOSITORY,
  SIGNAL_REPOSITORY,
  type EventRepository,
  type SignalRepository,
} from "../../ports";
import type { CanonicalEvent } from "../../domain/events/canonical-event";
import type { Signal } from "../../domain/signals/signal";

/**
 * The dashboard's read model.
 *
 * Extracted from the controller because the health score is a domain judgement,
 * not request handling: it decides what the product is willing to *claim* about
 * an operation, which is the one thing in here worth testing on its own.
 *
 * The governing rule is that absence of evidence is not evidence of health. A
 * tenant whose collectors have gone quiet must not be told everything is fine —
 * that is the precise failure this product exists to catch, and reporting it
 * from our own dashboard would be self-refuting.
 */

/** The window every figure on the dashboard is computed over. */
const WINDOW_MS = 24 * 60 * 60 * 1000;

/** Bound on how many events are pulled to compute a score. */
const SAMPLE_LIMIT = 200;

export type HealthStatus = "healthy" | "healthy-with-risks" | "degraded" | "critical" | "unknown";

/**
 * Why no score could be produced.
 *
 * The two cases are operationally different and must not be collapsed: a tenant
 * that has never sent an event is still being set up, while one that has sent
 * events before and stopped has something broken *right now*.
 */
export type UnknownReason = "no_events_observed" | "collector_stopped_reporting";

export interface OperationalHealth {
  /** Null when there is not enough observed data to compute a score. Never 0 for "we don't know". */
  score: number | null;
  /**
   * Null rather than a repeat of `score`.
   *
   * No history of scores is stored yet, so there is genuinely no previous
   * period to compare against. Echoing the current score here — which is what
   * this endpoint used to do — renders as "0% change" and reads to an operator
   * as a measured, stable trend.
   */
  previousScore: number | null;
  average7d: number | null;
  average30d: number | null;
  status: HealthStatus;
  statusLabel: string;
  /** Set only when `status` is "unknown". */
  unknownReason?: UnknownReason;
  /** Only points actually measured. Empty while nothing has been observed. */
  series: Array<{ t: number; value: number }>;
  contributions: Array<{ key: string; label: string; score: number; weight: number; delta: number }>;
  /** What the figures above are based on, so the console can state their coverage. */
  observedWindow: { from: number; to: number; eventCount: number };
}

export interface EventBucket {
  t: number;
  total: number;
  failures: number;
  degraded: number;
}

export interface Kpi {
  key: string;
  label: string;
  /** Null when the underlying figure is unknown rather than zero. */
  value: number | null;
  unit: "count" | "percent" | "score";
  polarity: "higher-is-better" | "lower-is-better" | "neutral";
  status?: "unknown";
  reason?: UnknownReason;
}

export interface EmergingRisk {
  id: string;
  severity: Signal["severity"];
  processId: string;
  processName: string;
  headline: string;
  detail: string;
  confidence: number;
  detectedAt: number;
  potentialImpact: Signal["potentialImpact"];
  signalId: string;
  velocity: number;
}

const STATUS_LABELS: Record<HealthStatus, string> = {
  healthy: "healthy",
  "healthy-with-risks": "healthy with risks",
  degraded: "degraded",
  critical: "critical",
  unknown: "not enough data",
};

@Injectable()
export class OverviewService {
  constructor(
    @Inject(EVENT_REPOSITORY) private readonly events: EventRepository,
    @Inject(SIGNAL_REPOSITORY) private readonly signals: SignalRepository,
  ) {}

  async kpis(organizationId: string, now = Date.now()): Promise<Kpi[]> {
    const [lifetimeEvents, windowEvents, activeSignals] = await Promise.all([
      this.events.countByOrganization(organizationId),
      this.recentEvents(organizationId, now),
      this.activeSignals(organizationId),
    ]);

    // Signal counts are always knowable — a signal either exists in our own
    // store or it does not, and that does not depend on a collector.
    const kpis: Kpi[] = [
      {
        key: "active-signals",
        label: "Active signals",
        value: activeSignals.length,
        unit: "count",
        polarity: "lower-is-better",
      },
      {
        key: "critical-signals",
        label: "Critical signals",
        value: activeSignals.filter((signal) => signal.severity === "critical").length,
        unit: "count",
        polarity: "lower-is-better",
      },
    ];

    const unknown = this.unknownReason(lifetimeEvents, windowEvents.length);

    return [
      {
        key: "events",
        label: "Events observed",
        // A count of events in a window really is zero when nothing arrived and
        // the pipeline is healthy — but if the tenant used to report and has
        // stopped, zero is a lie about the operation rather than a fact about
        // it, so it degrades to unknown with a reason.
        value: unknown === "collector_stopped_reporting" ? null : windowEvents.length,
        unit: "count",
        polarity: "higher-is-better",
        ...(unknown === "collector_stopped_reporting"
          ? { status: "unknown" as const, reason: unknown }
          : {}),
      },
      ...kpis,
    ];
  }

  async operationalHealth(organizationId: string, now = Date.now()): Promise<OperationalHealth> {
    const [lifetimeEvents, windowEvents, signals] = await Promise.all([
      this.events.countByOrganization(organizationId),
      this.recentEvents(organizationId, now),
      this.activeSignals(organizationId),
    ]);

    const observedWindow = { from: now - WINDOW_MS, to: now, eventCount: windowEvents.length };
    const unknown = this.unknownReason(lifetimeEvents, windowEvents.length);

    if (unknown) {
      return {
        score: null,
        previousScore: null,
        average7d: null,
        average30d: null,
        status: "unknown",
        statusLabel: STATUS_LABELS.unknown,
        unknownReason: unknown,
        series: [],
        contributions: [],
        observedWindow,
      };
    }

    const score = this.healthScore(windowEvents, signals);

    return {
      score,
      previousScore: null,
      average7d: null,
      average30d: null,
      status: this.statusFor(score),
      statusLabel: STATUS_LABELS[this.statusFor(score)],
      series: [{ t: now, value: score }],
      contributions: this.contributions(windowEvents, signals),
      observedWindow,
    };
  }

  async emergingRisks(organizationId: string, limit = 20): Promise<EmergingRisk[]> {
    const signals = await this.activeSignals(organizationId);

    return signals.slice(0, limit).map((signal) => ({
      id: signal.id,
      severity: signal.severity,
      processId: signal.processId ?? "unknown",
      processName: signal.processName,
      headline: signal.title,
      detail: signal.summary,
      confidence: signal.confidence,
      detectedAt: signal.detectedAt,
      potentialImpact: signal.potentialImpact,
      signalId: signal.id,
      velocity: signal.durationMinutes > 0 ? 1 / signal.durationMinutes : 0,
    }));
  }

  async eventVolume(organizationId: string, now = Date.now()): Promise<EventBucket[]> {
    const events = await this.recentEvents(organizationId, now);
    const buckets = new Map<number, EventBucket>();

    for (const event of events) {
      const bucketStart = Math.floor(event.timestamp / 3_600_000) * 3_600_000;
      const bucket = buckets.get(bucketStart) ?? { t: bucketStart, total: 0, failures: 0, degraded: 0 };
      bucket.total += 1;
      if (isFailure(event)) bucket.failures += 1;
      if (event.outcome === "degraded") bucket.degraded += 1;
      buckets.set(bucketStart, bucket);
    }

    // Only buckets that contain something. An hour with no events is not
    // asserted to be an hour with zero activity — the gap in the chart is the
    // honest rendering of a gap in the data.
    return [...buckets.values()].sort((a, b) => a.t - b.t);
  }

  /**
   * Whether a score can honestly be computed, and if not, why.
   *
   * The distinction is drawn from lifetime volume: a tenant that has never sent
   * anything is being onboarded, while one with history and an empty window has
   * a collector that stopped. Returning null means "go ahead and score it".
   */
  private unknownReason(lifetimeEvents: number, windowEvents: number): UnknownReason | null {
    if (windowEvents > 0) return null;
    return lifetimeEvents === 0 ? "no_events_observed" : "collector_stopped_reporting";
  }

  private statusFor(score: number): HealthStatus {
    if (score >= 85) return "healthy";
    if (score >= 65) return "healthy-with-risks";
    if (score >= 40) return "degraded";
    return "critical";
  }

  /**
   * Composite score over the observed window.
   *
   * Only ever called with at least one event — the no-data case is decided
   * before this runs, so there is no branch here that invents a score for an
   * empty sample.
   */
  private healthScore(events: CanonicalEvent[], signals: Signal[]): number {
    const failures = events.filter(isFailure).length;
    const degraded = events.filter((event) => event.outcome === "degraded").length;

    return clampScore(
      100 - (failures / events.length) * 70 - (degraded / events.length) * 20 - signals.length * 2,
    );
  }

  /**
   * How the score was reached, per dimension.
   *
   * `delta` is 0 across the board because no previous period is stored to
   * compare against — not because nothing moved. The console shows this next to
   * the score, so an invented delta would be an invented trend.
   */
  private contributions(
    events: CanonicalEvent[],
    signals: Signal[],
  ): OperationalHealth["contributions"] {
    const failures = events.filter(isFailure).length;
    const degraded = events.filter((event) => event.outcome === "degraded").length;

    return [
      {
        key: "reliability",
        label: "Reliability",
        score: clampScore(100 - (failures / events.length) * 100),
        weight: 0.7,
        delta: 0,
      },
      {
        key: "latency",
        label: "Latency",
        score: clampScore(100 - (degraded / events.length) * 100),
        weight: 0.2,
        delta: 0,
      },
      {
        key: "signals",
        label: "Active signals",
        score: clampScore(100 - signals.length * 10),
        weight: 0.1,
        delta: 0,
      },
    ];
  }

  private async activeSignals(organizationId: string): Promise<Signal[]> {
    return this.signals.list(organizationId, { states: ["active", "acknowledged"] }, SAMPLE_LIMIT);
  }

  private async recentEvents(organizationId: string, now: number): Promise<CanonicalEvent[]> {
    const page = await this.events.list({
      organizationId,
      from: now - WINDOW_MS,
      to: now,
      limit: SAMPLE_LIMIT,
    });
    return page.items;
  }
}

/** A timeout is a failure that took longer to admit it. */
function isFailure(event: CanonicalEvent): boolean {
  return event.outcome === "failure" || event.outcome === "timeout";
}

function clampScore(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}
