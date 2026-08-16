import {
  CANONICAL_SCHEMA_VERSION,
  type CanonicalEvent,
  type EventOutcome,
} from "../../src/domain/events/canonical-event";
import {
  createBaseline,
  foldObservation,
  type Baseline,
  type BaselineMetric,
} from "../../src/domain/detection/baseline";
import type { IdGenerator } from "../../src/ports";

/** Fixed clock so every assertion about durations is deterministic. */
export const T0 = Date.UTC(2026, 2, 1, 12, 0, 0);

export const ORG = "org_test";

/**
 * Deterministic id generator.
 *
 * Sequential rather than random so that a failing assertion names a stable id
 * and the diff is readable.
 */
export function sequentialIds(): IdGenerator {
  const counters = new Map<string, number>();
  return {
    generate(prefix: string): string {
      const next = (counters.get(prefix) ?? 0) + 1;
      counters.set(prefix, next);
      return `${prefix}_${String(next).padStart(4, "0")}`;
    },
  };
}

export function makeEvent(overrides: Partial<CanonicalEvent> = {}): CanonicalEvent {
  const timestamp = overrides.timestamp ?? T0;
  return {
    id: overrides.id ?? `evt_${Math.random().toString(36).slice(2, 10)}`,
    organizationId: ORG,
    sourceEventId: "src-1",
    source: "generic",
    eventType: "checkout.completed",
    entityType: "order",
    entityId: "ord_1",
    timestamp,
    receivedAt: timestamp,
    correlationId: "corr-1",
    outcome: "success",
    severity: "info",
    durationMs: 200,
    message: "ok",
    payload: {},
    metadata: {},
    processId: "proc_checkout",
    processingStatus: "processed",
    schemaVersion: CANONICAL_SCHEMA_VERSION,
    idempotencyKey: "key-1",
    ...overrides,
  };
}

/**
 * Builds a run of events with a given failure count and latency profile.
 * Ids are sequential so `relatedEventIds` assertions are stable.
 */
export function makeEvents(params: {
  count: number;
  failures?: number;
  durationMs?: number | ((index: number) => number);
  startAt?: number;
  spacingMs?: number;
  outcome?: EventOutcome;
}): CanonicalEvent[] {
  const {
    count,
    failures = 0,
    durationMs = 200,
    startAt = T0,
    spacingMs = 1_000,
    outcome = "failure",
  } = params;

  return Array.from({ length: count }, (_, index) => {
    const duration = typeof durationMs === "function" ? durationMs(index) : durationMs;
    return makeEvent({
      id: `evt_${String(index).padStart(4, "0")}`,
      timestamp: startAt + index * spacingMs,
      receivedAt: startAt + index * spacingMs,
      durationMs: duration,
      outcome: index < failures ? outcome : "success",
      severity: index < failures ? "error" : "info",
    });
  });
}

/** A baseline warmed to `count` observations of `value`. */
export function warmBaseline(
  metric: BaselineMetric,
  value: number,
  count = 20,
  scopeKey = "process:proc_checkout",
): Baseline {
  let baseline = createBaseline(ORG, scopeKey, metric, T0);
  for (let i = 0; i < count; i += 1) {
    baseline = foldObservation(baseline, value, T0);
  }
  return baseline;
}

/** Warms a baseline with jitter so its variance is non-zero, as real series are. */
export function warmBaselineWithSpread(
  metric: BaselineMetric,
  values: readonly number[],
  scopeKey = "process:proc_checkout",
): Baseline {
  let baseline = createBaseline(ORG, scopeKey, metric, T0);
  for (const value of values) {
    baseline = foldObservation(baseline, value, T0);
  }
  return baseline;
}

export function baselineMap(...baselines: Baseline[]): Map<BaselineMetric, Baseline> {
  return new Map(baselines.map((baseline) => [baseline.metric, baseline]));
}
