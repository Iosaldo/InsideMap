import { describe, expect, it } from "vitest";

import { computeHealth, slaCompliancePct } from "./health";
import { buildIntegrations } from "./integrations";
import { buildProcessSummaries } from "./processes";
import { runSearch } from "./search";
import { bucketEvents, buildFacets } from "./timeline";
import { makeEvent, T0 } from "../../../test/support/factories";
import type { WindowObservations } from "../detection/detector";
import type { ProcessConfigRecord } from "../../ports";

/**
 * The analytics domain is pure, so these tests need no application, no database
 * and no HTTP. What they mostly assert is a single property, in the several
 * places it has to hold: **an absent measurement is never substituted with a
 * number.**
 */

const HOUR = 60 * 60 * 1000;

function observations(overrides: Partial<WindowObservations> = {}): WindowObservations {
  return {
    eventCount: 100,
    failureCount: 0,
    errorRate: 0,
    latencyP95Ms: 200,
    latencyMeanMs: 120,
    throughputPerMinute: 10,
    durationSampleCount: 100,
    ...overrides,
  };
}

function config(overrides: Partial<ProcessConfigRecord> = {}): ProcessConfigRecord {
  return {
    id: "pcfg_checkout",
    organizationId: "org_test",
    scopeKey: "process:checkout",
    slug: "checkout",
    displayName: "Checkout",
    domain: "Revenue",
    owner: "Dana",
    ownerTeam: "Payments",
    description: "",
    businessImpact: 0.9,
    slaTargetMs: 800,
    costPerFailure: null,
    currency: "EUR",
    ...overrides,
  };
}

describe("computeHealth", () => {
  it("reports unknown, not zero and not perfect, when nothing was observed", () => {
    const reading = computeHealth({
      observations: observations({ eventCount: 0, latencyP95Ms: null, latencyMeanMs: null }),
      slaTargetMs: 800,
      openSignalSeverities: [],
    });

    expect(reading.score).toBeNull();
    expect(reading.status).toBe("unknown");
    expect(reading.sampleCount).toBe(0);
  });

  it("scores a clean window at the top of the range", () => {
    const reading = computeHealth({
      observations: observations(),
      slaTargetMs: 800,
      openSignalSeverities: [],
    });

    expect(reading.score).toBeGreaterThan(95);
    expect(reading.status).toBe("normal");
  });

  it("drops the latency dimension when no SLA is configured, rather than scoring it", () => {
    const withoutSla = computeHealth({
      observations: observations(),
      slaTargetMs: null,
      openSignalSeverities: [],
    });

    expect(withoutSla.contributions.map((entry) => entry.key)).toEqual([
      "reliability",
      "signals",
    ]);
    // The remaining weights are redistributed, so they still describe the whole
    // score rather than a fraction of it.
    const total = withoutSla.contributions.reduce((sum, entry) => sum + entry.weight, 0);
    expect(total).toBeCloseTo(1, 10);
  });

  it("does not penalise a process for lacking an SLA", () => {
    const inputs = { observations: observations(), openSignalSeverities: [] };
    const withSla = computeHealth({ ...inputs, slaTargetMs: 800 });
    const withoutSla = computeHealth({ ...inputs, slaTargetMs: null });

    // Latency was comfortably inside the target, so removing the dimension
    // should not move the score materially in either direction.
    expect(Math.abs((withoutSla.score ?? 0) - (withSla.score ?? 0))).toBeLessThan(2);
  });

  it("weights a critical signal more heavily than a low one", () => {
    const critical = computeHealth({
      observations: observations(),
      slaTargetMs: 800,
      openSignalSeverities: ["critical"],
    });
    const low = computeHealth({
      observations: observations(),
      slaTargetMs: 800,
      openSignalSeverities: ["low"],
    });

    expect(critical.score!).toBeLessThan(low.score!);
  });

  it("falls to critical when most operations fail", () => {
    const reading = computeHealth({
      observations: observations({ failureCount: 60, errorRate: 0.6 }),
      slaTargetMs: 800,
      openSignalSeverities: ["critical"],
    });

    expect(reading.status).toBe("critical");
  });
});

describe("slaCompliancePct", () => {
  it("is null without a target — an unmeasured obligation is not a met one", () => {
    expect(slaCompliancePct([100, 200], null)).toBeNull();
  });

  it("is null when nothing reported a duration", () => {
    expect(slaCompliancePct([], 800)).toBeNull();
  });

  it("counts operations at exactly the target as compliant", () => {
    expect(slaCompliancePct([800, 800, 1600], 800)).toBeCloseTo(66.7, 1);
  });
});

describe("buildProcessSummaries", () => {
  const window = { windowStartMs: T0, windowEndMs: T0 + HOUR };

  it("includes a configured process that reported nothing, as unmeasurable", () => {
    const [summary] = buildProcessSummaries({
      configs: [config()],
      events: [],
      previousEvents: [],
      signals: [],
      ...window,
    });

    expect(summary!.id).toBe("checkout");
    expect(summary!.healthScore).toBeNull();
    expect(summary!.status).toBe("unknown");
    expect(summary!.lastEventAt).toBeNull();
  });

  it("includes a process discovered from events but never configured", () => {
    const summaries = buildProcessSummaries({
      configs: [],
      events: [makeEvent({ processId: "refunds", timestamp: T0 + 60_000 })],
      previousEvents: [],
      signals: [],
      ...window,
    });

    const discovered = summaries.find((summary) => summary.id === "refunds");
    expect(discovered).toBeDefined();
    expect(discovered!.domain).toBe("Unassigned");
    expect(discovered!.healthScore).not.toBeNull();
  });

  it("sorts unmeasurable above healthy — a dead collector outranks a green tick", () => {
    const summaries = buildProcessSummaries({
      configs: [config(), config({ id: "pcfg_silent", scopeKey: "process:silent", slug: "silent" })],
      events: Array.from({ length: 20 }, (_unused, index) =>
        makeEvent({
          id: `evt_${index}`,
          processId: "checkout",
          timestamp: T0 + index * 1000,
          durationMs: 100,
        }),
      ),
      previousEvents: [],
      signals: [],
      ...window,
    });

    expect(summaries.map((summary) => summary.id)).toEqual(["silent", "checkout"]);
  });

  it("derives error rate from failures, excluding retries", () => {
    const events = [
      makeEvent({ id: "a", processId: "checkout", outcome: "failure", timestamp: T0 + 1 }),
      makeEvent({ id: "b", processId: "checkout", outcome: "retry", timestamp: T0 + 2 }),
      makeEvent({ id: "c", processId: "checkout", outcome: "success", timestamp: T0 + 3 }),
      makeEvent({ id: "d", processId: "checkout", outcome: "success", timestamp: T0 + 4 }),
    ];

    const [summary] = buildProcessSummaries({
      configs: [config()],
      events,
      previousEvents: [],
      signals: [],
      ...window,
    });

    // One failure in four events. The retry is not counted as a failure.
    expect(summary!.errorRatePct).toBe(25);
  });
});

describe("bucketEvents", () => {
  it("emits empty buckets rather than skipping silent intervals", () => {
    const buckets = bucketEvents(
      [makeEvent({ timestamp: T0 + 100 })],
      T0,
      T0 + 4 * HOUR,
      4,
    );

    expect(buckets).toHaveLength(4);
    expect(buckets.map((bucket) => bucket.total)).toEqual([1, 0, 0, 0]);
  });

  it("places an event on the closing edge in the last bucket, not past it", () => {
    const buckets = bucketEvents([makeEvent({ timestamp: T0 + HOUR })], T0, T0 + HOUR, 4);

    expect(buckets[3]!.total).toBe(1);
  });

  it("counts failures and degraded separately", () => {
    const buckets = bucketEvents(
      [
        makeEvent({ id: "a", timestamp: T0, outcome: "failure" }),
        makeEvent({ id: "b", timestamp: T0, outcome: "degraded" }),
        makeEvent({ id: "c", timestamp: T0, outcome: "timeout" }),
      ],
      T0,
      T0 + HOUR,
      1,
    );

    // Degraded is slow, not broken, so it is not a failure.
    expect(buckets[0]).toMatchObject({ total: 3, failures: 2, degraded: 1 });
  });
});

describe("buildFacets", () => {
  it("offers only values present in the window", () => {
    const facets = buildFacets([
      makeEvent({ id: "a", source: "stripe", eventType: "checkout.paid", processId: "checkout" }),
      makeEvent({ id: "b", source: "stripe", eventType: "checkout.paid", processId: null }),
    ]);

    expect(facets).toEqual({
      sources: ["stripe"],
      types: ["checkout.paid"],
      processIds: ["checkout"],
    });
  });
});

describe("buildIntegrations", () => {
  const now = T0 + HOUR;

  it("reports a silent source as disconnected and unknown, never as healthy", () => {
    const [integration] = buildIntegrations({
      // Delivered once, three hours before the window closed.
      events: [makeEvent({ source: "stripe", timestamp: now - 3 * HOUR })],
      windowEndMs: now,
    });

    expect(integration!.state).toBe("disconnected");
    // Silence is an absence of measurement, not a measurement of failure.
    expect(integration!.health).toBe("unknown");
  });

  it("reports a failing source as error", () => {
    const [integration] = buildIntegrations({
      events: Array.from({ length: 10 }, (_unused, index) =>
        makeEvent({
          id: `evt_${index}`,
          source: "stripe",
          timestamp: now - 60_000,
          outcome: index < 5 ? "failure" : "success",
        }),
      ),
      windowEndMs: now,
    });

    expect(integration!.state).toBe("error");
    expect(integration!.errorRatePct).toBe(50);
  });

  it("names an unknown source instead of inventing a vendor for it", () => {
    const [integration] = buildIntegrations({
      events: [makeEvent({ source: "acme_billing", timestamp: now - 1000 })],
      windowEndMs: now,
    });

    expect(integration!.vendor).toBe("Acme Billing");
    expect(integration!.state).toBe("connected");
  });
});

describe("runSearch", () => {
  const processes = [
    {
      id: "checkout",
      name: "Checkout",
      slug: "checkout",
      domain: "Revenue",
      owner: "Dana",
      ownerTeam: "Payments",
      status: "normal" as const,
      healthScore: 98,
      healthDelta: null,
      throughputPerMin: 1,
      avgDurationMs: null,
      p95DurationMs: null,
      errorRatePct: 0,
      slaCompliancePct: null,
      slaTargetMs: null,
      volume24h: 0,
      activeSignals: 0,
      healthSeries: [],
      lastEventAt: null,
    },
  ];

  it("ignores a query shorter than two characters", () => {
    expect(runSearch({ query: "c", processes, signals: [], events: [] })).toEqual([]);
  });

  it("names the field it matched on", () => {
    const [result] = runSearch({ query: "payments", processes, signals: [], events: [] });

    expect(result).toMatchObject({ group: "process", matchedOn: "team" });
  });

  it("caps each group so one noisy domain cannot crowd out the others", () => {
    const events = Array.from({ length: 40 }, (_unused, index) =>
      makeEvent({ id: `evt_${index}`, eventType: "checkout.paid" }),
    );

    const results = runSearch({ query: "checkout", processes, signals: [], events });

    expect(results.filter((result) => result.group === "event")).toHaveLength(5);
    expect(results.filter((result) => result.group === "process")).toHaveLength(1);
  });
});
