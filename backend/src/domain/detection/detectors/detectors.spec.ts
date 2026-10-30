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
import { CiHealthDetector } from "./ci-health.detector";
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

/**
 * CI health.
 *
 * The point of this detector is that the transactional gates are unreachable at
 * a repository's volume, so these assert the calibration as much as the finding:
 * it must speak at ten runs where `ErrorRateDetector` needs twenty, and stay
 * quiet at a move that would have fired one.
 */
describe("CiHealthDetector", () => {
  const detector = new CiHealthDetector();

  /** Six hours, the window a connected repository is provisioned with. */
  const CI_WINDOW_MS = 6 * 60 * 60_000;

  function ciWindow(events: readonly CanonicalEvent[]) {
    return buildDetectionWindow({
      organizationId: ORG,
      scopeKey: "process:github-acme-checkout-ci",
      scopeLabel: "acme/checkout CI",
      processId: "github-acme-checkout-ci",
      events,
      windowStartMs: T0,
      windowEndMs: T0 + CI_WINDOW_MS,
    });
  }

  it("fires on a pipeline that started failing, at a volume the transactional detector ignores", () => {
    // 12 runs, 6 failed — a repository's traffic, not a payment stream's.
    const events = makeEvents({ count: 12, failures: 6, spacingMs: 60_000, durationMs: 120_000 });
    const result = detector.evaluate(
      ciWindow(events),
      contextOf([warmBaseline("error-rate", 0.05, 20, "process:github-acme-checkout-ci")]),
    );

    expect(result.kind).toBe("finding");
    if (result.kind !== "finding") return;

    expect(result.finding.detector).toBe("ci-health");
    expect(result.finding.fingerprint).toBe("ci-health:process:github-acme-checkout-ci");
    expect(result.finding.title).toContain("acme/checkout CI");
    // Impact is stated in delivery terms, never invented currency — a repository
    // has no configured cost basis.
    expect(result.finding.impactStatement).toContain("cannot be verified");
    expect(result.finding.relatedEventIds.length).toBe(6);

    // The same window is beneath ErrorRateDetector's floor, which is the whole
    // reason this detector exists.
    expect(new ErrorRateDetector().evaluate(ciWindow(events), contextOf([
      warmBaseline("error-rate", 0.05, 20, "process:github-acme-checkout-ci"),
    ])).kind).toBe("none");
  });

  it("stays quiet below the run floor, however bad the rate looks", () => {
    // 4 of 6 failed is 67%, and means nothing: one flaky job moves it 17 points.
    const result = detector.evaluate(
      ciWindow(makeEvents({ count: 6, failures: 4, spacingMs: 60_000 })),
      contextOf([warmBaseline("error-rate", 0.05, 20, "process:github-acme-checkout-ci")]),
    );

    expect(result.kind).toBe("none");
  });

  it("stays quiet for a small rise that a transactional stream would report", () => {
    // 15 runs, 2 failed = 13%, against a 5% baseline. Eight points is inside the
    // noise a small denominator produces on its own.
    const result = detector.evaluate(
      ciWindow(makeEvents({ count: 15, failures: 2, spacingMs: 60_000 })),
      contextOf([warmBaseline("error-rate", 0.05, 20, "process:github-acme-checkout-ci")]),
    );

    expect(result.kind).toBe("none");
  });

  it("says nothing until the baseline has warmed", () => {
    const result = detector.evaluate(
      ciWindow(makeEvents({ count: 12, failures: 8, spacingMs: 60_000 })),
      contextOf([warmBaseline("error-rate", 0.05, 2, "process:github-acme-checkout-ci")]),
    );

    // A pipeline that has always failed is not a pipeline that started failing.
    expect(result.kind).toBe("none");
  });

  it("reports the slowdown only when durations were actually recorded", () => {
    const withDurations = detector.evaluate(
      ciWindow(makeEvents({ count: 12, failures: 6, spacingMs: 60_000, durationMs: 600_000 })),
      contextOf([
        warmBaseline("error-rate", 0.05, 20, "process:github-acme-checkout-ci"),
        warmBaseline("latency-p95", 120_000, 20, "process:github-acme-checkout-ci"),
      ]),
    );

    expect(withDurations.kind).toBe("finding");
    if (withDurations.kind !== "finding") return;
    expect(withDurations.finding.summary).toContain("slower");

    // `deployment_status` and most `check_run` deliveries report no duration at
    // all, which is the case that must not produce invented latency evidence.
    const untimed = makeEvents({ count: 12, failures: 6, spacingMs: 60_000 }).map((event) => ({
      ...event,
      durationMs: null,
    }));

    const withoutDurations = detector.evaluate(
      ciWindow(untimed),
      contextOf([warmBaseline("error-rate", 0.05, 20, "process:github-acme-checkout-ci")]),
    );

    expect(withoutDurations.kind).toBe("finding");
    if (withoutDurations.kind !== "finding") return;
    // No duration evidence invented for a pipeline that reported none.
    expect(withoutDurations.finding.evidence.some((item) => item.metric === "latency-p95")).toBe(false);
  });
});

describe("buildDetectionWindow", () => {
  it("excludes neutral lifecycle events from the error-rate denominator", () => {
    const operational = makeEvents({ count: 10, failures: 2 });
    const neutrals = makeEvents({ count: 10, failures: 0 }).map((event, index) => ({
      ...event,
      id: `neu_${index}`,
      outcome: "neutral" as const,
      eventType: "create.branch",
    }));

    const window = windowOf([...operational, ...neutrals]);

    expect(window.events).toHaveLength(20);
    expect(window.observations.eventCount).toBe(10);
    expect(window.observations.failureCount).toBe(2);
    expect(window.observations.errorRate).toBeCloseTo(0.2);
  });
});
