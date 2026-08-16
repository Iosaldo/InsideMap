import { describe, expect, it } from "vitest";

import {
  baselineMap,
  makeEvents,
  ORG,
  sequentialIds,
  T0,
  warmBaseline,
} from "../../../test/support/factories";
import { DetectionEngine, type EvaluationInput } from "./engine";
import { ErrorRateDetector } from "./detectors/error-rate.detector";
import { buildDetectionWindow } from "./window";
import type { Baseline } from "./baseline";
import type { ConditionRecord } from "../../ports";
import type { Signal } from "../signals/signal";
import type { CanonicalEvent } from "../events/canonical-event";

const WINDOW_MS = 5 * 60_000;

function inputFor(
  events: readonly CanonicalEvent[],
  overrides: Partial<EvaluationInput> = {},
): EvaluationInput {
  const baselines: Map<string, Baseline> = baselineMap(warmBaseline("error-rate", 0.02));
  return {
    window: buildDetectionWindow({
      organizationId: ORG,
      scopeKey: "process:proc_checkout",
      scopeLabel: "Checkout",
      processId: "proc_checkout",
      events,
      windowStartMs: T0,
      windowEndMs: T0 + WINDOW_MS,
    }),
    baselines: baselines as EvaluationInput["baselines"],
    conditions: new Map<string, ConditionRecord>(),
    openSignals: [],
    recurrenceCounts: new Map(),
    businessImpact: 0.8,
    slaTargetMs: null,
    impactBasis: { costPerFailedOperation: null, currency: "EUR" },
    processName: "Checkout",
    now: T0 + WINDOW_MS,
    ...overrides,
  };
}

function engine() {
  return new DetectionEngine([new ErrorRateDetector()], sequentialIds());
}

const failingEvents = () => makeEvents({ count: 100, failures: 25 });

describe("DetectionEngine", () => {
  it("turns a finding into a scored signal carrying its evidence", () => {
    const output = engine().evaluate(inputFor(failingEvents()));

    expect(output.signals).toHaveLength(1);
    const signal = output.signals[0];
    if (!signal) throw new Error("expected a signal");

    expect(signal.id).toMatch(/^sig_/);
    expect(signal.organizationId).toBe(ORG);
    expect(signal.state).toBe("active");
    expect(signal.risk.finalScore).toBeGreaterThan(0);
    expect(signal.risk.method).toBe("weighted-geometric-mean");

    // Every hypothesis must reference evidence that actually exists.
    const evidenceIds = new Set(signal.evidence.map((item) => item.id));
    for (const hypothesis of signal.hypotheses) {
      for (const id of hypothesis.supportingEvidenceIds) {
        expect(evidenceIds.has(id)).toBe(true);
      }
    }
    expect(signal.hypotheses.some((h) => h.supportingEvidenceIds.length > 0)).toBe(true);
  });

  it("reports no monetary impact when no cost basis is configured", () => {
    const output = engine().evaluate(inputFor(failingEvents()));
    expect(output.signals[0]?.potentialImpact.amount).toBe(0);
  });

  it("prices impact only when the organization supplied a cost basis", () => {
    const output = engine().evaluate(
      inputFor(failingEvents(), {
        impactBasis: { costPerFailedOperation: 12.5, currency: "EUR" },
      }),
    );

    expect(output.signals[0]?.potentialImpact.amount).toBeGreaterThan(0);
    expect(output.signals[0]?.potentialImpact.currency).toBe("EUR");
  });

  it("updates the existing signal instead of creating a duplicate", () => {
    const subject = engine();
    const first = subject.evaluate(inputFor(failingEvents()));
    const existing = first.signals[0];
    if (!existing) throw new Error("expected a signal");

    const second = subject.evaluate(
      inputFor(failingEvents(), {
        openSignals: [existing],
        conditions: new Map(first.conditions.map((c) => [c.fingerprint, c])),
        now: T0 + WINDOW_MS * 2,
      }),
    );

    expect(second.signals).toHaveLength(1);
    expect(second.signals[0]?.id).toBe(existing.id);
    expect(second.signals[0]?.detectedAt).toBe(existing.detectedAt);
    // The condition has now been present for two windows, so it looks older.
    expect(second.signals[0]?.durationMinutes).toBeGreaterThan(existing.durationMinutes);
  });

  it("preserves an operator's acknowledgement across re-evaluation", () => {
    const subject = engine();
    const first = subject.evaluate(inputFor(failingEvents()));
    const acknowledged: Signal = {
      ...(first.signals[0] as Signal),
      state: "acknowledged",
      acknowledgedBy: "ana@example.com",
    };

    const second = subject.evaluate(
      inputFor(failingEvents(), {
        openSignals: [acknowledged],
        conditions: new Map(first.conditions.map((c) => [c.fingerprint, c])),
      }),
    );

    expect(second.signals[0]?.state).toBe("acknowledged");
    expect(second.signals[0]?.acknowledgedBy).toBe("ana@example.com");
  });

  it("keeps a muted signal muted", () => {
    const subject = engine();
    const first = subject.evaluate(inputFor(failingEvents()));
    const muted: Signal = { ...(first.signals[0] as Signal), state: "muted" };

    const second = subject.evaluate(
      inputFor(failingEvents(), {
        openSignals: [muted],
        conditions: new Map(first.conditions.map((c) => [c.fingerprint, c])),
      }),
    );

    expect(second.signals[0]?.state).toBe("muted");
  });

  it("resolves a signal once its condition stops appearing", () => {
    const subject = engine();
    const first = subject.evaluate(inputFor(failingEvents()));
    const open = first.signals[0];
    if (!open) throw new Error("expected a signal");

    // A healthy window: same scope, no elevated failures.
    const second = subject.evaluate(
      inputFor(makeEvents({ count: 100, failures: 1 }), {
        openSignals: [open],
        conditions: new Map(first.conditions.map((c) => [c.fingerprint, c])),
      }),
    );

    expect(second.signals).toHaveLength(0);
    expect(second.resolvedSignals).toHaveLength(1);
    expect(second.resolvedSignals[0]?.state).toBe("resolved");
    expect(second.clearedFingerprints).toContain(open.fingerprint);
  });

  it("damps the baseline update while an incident is open", () => {
    const healthy = engine().evaluate(inputFor(makeEvents({ count: 100, failures: 1 })));
    const anomalous = engine().evaluate(inputFor(failingEvents()));

    const healthyRate = healthy.baselines.find((b) => b.metric === "error-rate");
    const anomalousRate = anomalous.baselines.find((b) => b.metric === "error-rate");

    // Both windows fold an observation in, but the anomalous one must barely
    // move the baseline — otherwise the incident becomes the new normal and the
    // signal resolves itself while the problem is still happening.
    expect(healthyRate).toBeDefined();
    expect(anomalousRate).toBeDefined();
    expect(Math.abs((anomalousRate?.state.mean ?? 0) - 0.02)).toBeLessThan(
      Math.abs((healthyRate?.state.mean ?? 0) - 0.02) + 0.01,
    );
    expect(anomalousRate?.state.mean).toBeLessThan(0.03);
  });

  it("advances the condition streak on every window the condition is present", () => {
    const subject = engine();
    const first = subject.evaluate(inputFor(failingEvents()));
    expect(first.conditions[0]?.consecutiveHits).toBe(1);

    const second = subject.evaluate(
      inputFor(failingEvents(), {
        conditions: new Map(first.conditions.map((c) => [c.fingerprint, c])),
      }),
    );
    expect(second.conditions[0]?.consecutiveHits).toBe(2);
    expect(second.conditions[0]?.firstSeenAt).toBe(first.conditions[0]?.firstSeenAt);
  });
});
