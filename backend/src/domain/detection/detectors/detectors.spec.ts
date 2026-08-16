import { describe, expect, it } from "vitest";

import {
  baselineMap,
  makeEvents,
  ORG,
  T0,
  warmBaseline,
  warmBaselineWithSpread,
} from "../../../../test/support/factories";
import { buildDetectionWindow } from "../window";
import { NO_CONDITION_HISTORY, type DetectorContext } from "../detector";
import { ErrorRateDetector } from "./error-rate.detector";
import { LatencyDetector } from "./latency.detector";
import { SlaBreachDetector } from "./sla-breach.detector";
import type { Baseline } from "../baseline";
import type { CanonicalEvent } from "../../events/canonical-event";

const WINDOW_MS = 5 * 60_000;

function windowOf(events: readonly CanonicalEvent[]) {
  return buildDetectionWindow({
    organizationId: ORG,
    scopeKey: "process:proc_checkout",
    scopeLabel: "Checkout",
    processId: "proc_checkout",
    events,
    windowStartMs: T0,
    windowEndMs: T0 + WINDOW_MS,
  });
}

function contextOf(
  baselines: Baseline[],
  overrides: Partial<DetectorContext> = {},
): DetectorContext {
  return {
    baselines: baselineMap(...baselines),
    businessImpact: 0.8,
    slaTargetMs: null,
    history: () => NO_CONDITION_HISTORY,
    now: T0 + WINDOW_MS,
    ...overrides,
  };
}

describe("ErrorRateDetector", () => {
  const detector = new ErrorRateDetector();

  it("fires when the failure rate rises well above a warmed baseline", () => {
    const events = makeEvents({ count: 100, failures: 25 });
    const result = detector.evaluate(
      windowOf(events),
      contextOf([warmBaseline("error-rate", 0.02)]),
    );

    expect(result.kind).toBe("finding");
    if (result.kind !== "finding") return;

    expect(result.finding.category).toBe("failure-risk");
    expect(result.finding.confidence).toBeGreaterThan(0.9);
    expect(result.finding.evidence.length).toBeGreaterThanOrEqual(3);
    // Every piece of evidence must be an actual measurement.
    for (const item of result.finding.evidence) {
      expect(Number.isFinite(item.value)).toBe(true);
      expect(item.measurement.length).toBeGreaterThan(0);
    }
  });

  it("stays silent on a small sample even when the rate looks alarming", () => {
    // 3 failures out of 4 is 75% — and it is noise.
    const events = makeEvents({ count: 4, failures: 3 });
    const result = detector.evaluate(
      windowOf(events),
      contextOf([warmBaseline("error-rate", 0.02)]),
    );

    expect(result.kind).toBe("none");
  });

  it("stays silent on a statistically significant but trivial increase", () => {
    // 5000 events moving from 4.0% to 4.4% is overwhelming statistically and
    // means nothing operationally. This is the gate most systems omit.
    const events = makeEvents({ count: 5000, failures: 220 });
    const result = detector.evaluate(
      windowOf(events),
      contextOf([warmBaseline("error-rate", 0.04)]),
    );

    expect(result.kind).toBe("none");
  });

  it("stays silent while the baseline is still warming up", () => {
    const events = makeEvents({ count: 100, failures: 30 });
    const result = detector.evaluate(
      windowOf(events),
      contextOf([warmBaseline("error-rate", 0.02, 2)]),
    );

    expect(result.kind).toBe("none");
  });

  it("produces a stable fingerprint across evaluations of the same condition", () => {
    const first = detector.evaluate(
      windowOf(makeEvents({ count: 100, failures: 25 })),
      contextOf([warmBaseline("error-rate", 0.02)]),
    );
    const second = detector.evaluate(
      windowOf(makeEvents({ count: 120, failures: 40 })),
      contextOf([warmBaseline("error-rate", 0.02)]),
    );

    expect(first.kind).toBe("finding");
    expect(second.kind).toBe("finding");
    if (first.kind !== "finding" || second.kind !== "finding") return;
    expect(first.finding.fingerprint).toBe(second.finding.fingerprint);
  });
});

describe("LatencyDetector", () => {
  const detector = new LatencyDetector();

  // A realistic baseline series has spread; a perfectly flat one would make any
  // deviation look infinitely significant.
  const latencyBaseline = () =>
    warmBaselineWithSpread(
      "latency-p95",
      Array.from({ length: 40 }, (_, i) => 400 + (i % 7) * 10),
    );

  it("fires when p95 rises materially above baseline", () => {
    const events = makeEvents({
      count: 60,
      durationMs: (index) => (index < 57 ? 500 : 1400),
    });

    const result = detector.evaluate(windowOf(events), contextOf([latencyBaseline()]));

    expect(result.kind).toBe("finding");
    if (result.kind !== "finding") return;
    expect(result.finding.category).toBe("latency");
    expect(result.finding.evidence[0]?.metric).toBe("latency-p95");
  });

  it("stays silent on a small relative increase", () => {
    const events = makeEvents({ count: 60, durationMs: 450 });
    const result = detector.evaluate(windowOf(events), contextOf([latencyBaseline()]));
    expect(result.kind).toBe("none");
  });

  it("stays silent when too few operations reported a duration", () => {
    const events = makeEvents({ count: 10, durationMs: 5000 });
    const result = detector.evaluate(windowOf(events), contextOf([latencyBaseline()]));
    expect(result.kind).toBe("none");
  });

  it("does not fire on an unnaturally steady baseline without a real increase", () => {
    // Zero-variance baseline: the deviation floor must stop a 1ms wobble from
    // producing an enormous z-score.
    const steady = warmBaseline("latency-p95", 400, 40);
    const events = makeEvents({ count: 60, durationMs: 402 });

    const result = detector.evaluate(windowOf(events), contextOf([steady]));
    expect(result.kind).toBe("none");
  });

  it("ranks the dependency hypothesis higher when throughput is unchanged", () => {
    const events = makeEvents({
      count: 60,
      durationMs: (index) => (index < 57 ? 500 : 1400),
    });
    const throughput = warmBaseline("throughput", 60 / 5, 20);

    const result = detector.evaluate(
      windowOf(events),
      contextOf([latencyBaseline(), throughput]),
    );

    expect(result.kind).toBe("finding");
    if (result.kind !== "finding") return;

    const dependency = result.finding.hypotheses.find((h) =>
      h.statement.includes("downstream dependency"),
    );
    const capacity = result.finding.hypotheses.find((h) => h.statement.includes("capacity"));
    expect(dependency?.likelihood).toBeGreaterThan(capacity?.likelihood ?? 1);
  });
});

describe("SlaBreachDetector", () => {
  const detector = new SlaBreachDetector();

  it("reports the condition without firing on the first breaching window", () => {
    const events = makeEvents({ count: 40, durationMs: 900 });
    const result = detector.evaluate(windowOf(events), contextOf([], { slaTargetMs: 500 }));

    // Crucially not "none": the engine has to count this window so the next one
    // can fire.
    expect(result.kind).toBe("observed");
  });

  it("fires once the breach has persisted into a second window", () => {
    const events = makeEvents({ count: 40, durationMs: 900 });
    const result = detector.evaluate(
      windowOf(events),
      contextOf([], {
        slaTargetMs: 500,
        history: () => ({
          consecutiveHits: 1,
          firstSeenAt: T0 - WINDOW_MS,
          durationMinutes: 5,
        }),
      }),
    );

    expect(result.kind).toBe("finding");
    if (result.kind !== "finding") return;
    expect(result.finding.category).toBe("sla");
    expect(result.finding.confidence).toBeLessThan(1);
  });

  it("stays silent when compliance is within target", () => {
    const events = makeEvents({ count: 40, durationMs: 200 });
    const result = detector.evaluate(windowOf(events), contextOf([], { slaTargetMs: 500 }));
    expect(result.kind).toBe("none");
  });

  it("stays silent when no SLA target is configured", () => {
    const events = makeEvents({ count: 40, durationMs: 9000 });
    const result = detector.evaluate(windowOf(events), contextOf([]));
    expect(result.kind).toBe("none");
  });
});
