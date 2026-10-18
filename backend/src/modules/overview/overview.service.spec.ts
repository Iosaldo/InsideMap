import { describe, expect, it } from "vitest";

import { OverviewService } from "./overview.service";
import type { CanonicalEvent } from "../../domain/events/canonical-event";
import type { EventRepository, ProcessRepository, RecommendationRepository, SignalRepository } from "../../ports";
import type { Signal } from "../../domain/signals/signal";
import type { ProcessesService } from "../processes/processes.service";

/**
 * These tests exist for one invariant above all: the platform must never report
 * an operation it cannot see as healthy.
 *
 * That is the product's whole premise, so a regression here is not a cosmetic
 * bug — it is the dashboard telling a customer everything is fine while their
 * collectors are down, which is the exact scenario InsideMap is sold to prevent.
 */

const NOW = 1_760_000_000_000;
const ORG = "org_test";

function event(overrides: Partial<CanonicalEvent> = {}): CanonicalEvent {
  return {
    outcome: "success",
    timestamp: NOW - 60_000,
    ...overrides,
  } as CanonicalEvent;
}

/**
 * Stands in for the repositories rather than the service under test.
 *
 * `lifetime` is what separates "never reported" from "stopped reporting", so it
 * is settable independently of the windowed list.
 */
function serviceWith(options: {
  windowEvents?: CanonicalEvent[];
  lifetime?: number;
  signals?: Signal[];
}): OverviewService {
  const windowEvents = options.windowEvents ?? [];

  const events = {
    list: async () => ({ items: windowEvents, nextCursor: null }),
    countByOrganization: async () => options.lifetime ?? windowEvents.length,
    hasAny: async () => (options.lifetime ?? windowEvents.length) > 0,
  } as unknown as EventRepository;

  const signals = {
    list: async () => options.signals ?? [],
  } as unknown as SignalRepository;

  const processConfigs = {
    list: async () => [],
  } as unknown as ProcessRepository;

  const recommendations = {
    list: async () => [],
  } as unknown as RecommendationRepository;

  const processes = {
    summariesFromLoaded: () => [],
  } as unknown as ProcessesService;

  return new OverviewService(events, signals, processConfigs, recommendations, processes);
}

describe("OverviewService — operational health", () => {
  it("withholds a score for an organization that has never reported", async () => {
    const health = await serviceWith({ windowEvents: [], lifetime: 0 }).operationalHealth(ORG, NOW);

    expect(health.score).toBeNull();
    expect(health.status).toBe("unknown");
    expect(health.unknownReason).toBe("no_events_observed");
  });

  it("withholds a score when a collector that used to report has gone quiet", async () => {
    // The dangerous case: history exists, so the tenant is configured and
    // someone is relying on this number.
    const health = await serviceWith({ windowEvents: [], lifetime: 5_000 }).operationalHealth(ORG, NOW);

    expect(health.score).toBeNull();
    expect(health.status).toBe("unknown");
    expect(health.unknownReason).toBe("collector_stopped_reporting");
  });

  it("never reports silence as healthy, and never as zero", async () => {
    for (const lifetime of [0, 5_000]) {
      const health = await serviceWith({ windowEvents: [], lifetime }).operationalHealth(ORG, NOW);

      // Both of the wrong answers this endpoint used to be capable of giving.
      expect(health.score).not.toBe(100);
      expect(health.score).not.toBe(0);
      expect(health.status).not.toBe("healthy");
    }
  });

  it("invents no history when none is stored", async () => {
    const health = await serviceWith({
      windowEvents: [event(), event()],
      lifetime: 2,
    }).operationalHealth(ORG, NOW);

    expect(health.score).toBeGreaterThan(0);
    // Echoing the current score into these fields renders as a flat trend and
    // reads as a measurement. Null renders as an em dash and reads as absent.
    expect(health.previousScore).toBeNull();
    expect(health.average7d).toBeNull();
    expect(health.average30d).toBeNull();
  });

  it("scores a healthy window", async () => {
    const health = await serviceWith({
      windowEvents: Array.from({ length: 20 }, () => event()),
      lifetime: 20,
    }).operationalHealth(ORG, NOW);

    expect(health.score).toBe(100);
    expect(health.status).toBe("healthy");
    expect(health.observedWindow.eventCount).toBe(20);
  });

  it("drops the score when the window is mostly failures", async () => {
    const health = await serviceWith({
      windowEvents: [
        ...Array.from({ length: 8 }, () => event({ outcome: "failure" })),
        ...Array.from({ length: 2 }, () => event()),
      ],
      lifetime: 10,
    }).operationalHealth(ORG, NOW);

    expect(health.score).toBeLessThan(50);
    expect(health.status === "degraded" || health.status === "critical").toBe(true);
  });

  it("counts a timeout as a failure rather than ignoring it", async () => {
    const withTimeouts = await serviceWith({
      windowEvents: Array.from({ length: 10 }, () => event({ outcome: "timeout" })),
      lifetime: 10,
    }).operationalHealth(ORG, NOW);

    expect(withTimeouts.score).toBeLessThan(50);
  });

  it("reports the window the figures rest on", async () => {
    const health = await serviceWith({ windowEvents: [event()], lifetime: 1 }).operationalHealth(ORG, NOW);

    expect(health.observedWindow.to).toBe(NOW);
    expect(health.observedWindow.from).toBe(NOW - 24 * 60 * 60 * 1000);
  });
});

describe("OverviewService — KPIs", () => {
  it("reports an event count of unknown, not zero, when collection has stopped", async () => {
    const kpis = await serviceWith({ windowEvents: [], lifetime: 5_000 }).kpis(ORG, NOW);
    const events = kpis.find((kpi) => kpi.key === "events");

    expect(events?.value).toBeNull();
    expect(events?.status).toBe("unknown");
    expect(events?.reason).toBe("collector_stopped_reporting");
  });

  it("reports a genuine zero for an organization that has never reported", async () => {
    // Nothing has gone wrong here — there is simply nothing yet, and zero is
    // the truthful answer rather than a substitute for one.
    const kpis = await serviceWith({ windowEvents: [], lifetime: 0 }).kpis(ORG, NOW);
    const events = kpis.find((kpi) => kpi.key === "events");

    expect(events?.value).toBe(0);
    expect(events?.status).toBeUndefined();
  });

  it("still counts signals when no events are visible", async () => {
    // Signals live in our own store, so their count does not depend on a
    // collector and must not degrade to unknown alongside the event count.
    const signals = [{ severity: "critical" }, { severity: "high" }] as Signal[];
    const kpis = await serviceWith({ windowEvents: [], lifetime: 5_000, signals }).kpis(ORG, NOW);

    expect(kpis.find((kpi) => kpi.key === "active-signals")?.value).toBe(2);
    expect(kpis.find((kpi) => kpi.key === "critical-signals")?.value).toBe(1);
  });
});

describe("OverviewService — event volume", () => {
  it("omits hours with no observations rather than asserting zero activity", async () => {
    const buckets = await serviceWith({
      windowEvents: [event({ timestamp: NOW - 60_000 }), event({ timestamp: NOW - 7_200_000 })],
      lifetime: 2,
    }).eventVolume(ORG, NOW);

    // Two events two hours apart produce two buckets, not three with a zero in
    // the middle: an hour we observed nothing in is a gap, not a measurement.
    expect(buckets).toHaveLength(2);
    expect(buckets[0]!.t).toBeLessThan(buckets[1]!.t);
  });
});

describe("OverviewService — dashboard", () => {
  it("skips lifetime existence when the window already has events", async () => {
    let hasAnyCalls = 0;
    const windowEvents = [event(), event()];
    const events = {
      list: async () => ({ items: windowEvents, nextCursor: null }),
      countByOrganization: async () => 2,
      hasAny: async () => {
        hasAnyCalls += 1;
        return true;
      },
    } as unknown as EventRepository;
    const signals = { list: async () => [] } as unknown as SignalRepository;
    const processConfigs = { list: async () => [] } as unknown as ProcessRepository;
    const recommendations = { list: async () => [] } as unknown as RecommendationRepository;
    const processes = { summariesFromLoaded: () => [] } as unknown as ProcessesService;

    const snapshot = await new OverviewService(
      events,
      signals,
      processConfigs,
      recommendations,
      processes,
    ).dashboard(ORG, NOW);

    expect(hasAnyCalls).toBe(0);
    expect(snapshot.health.score).not.toBeNull();
    expect(snapshot.health.score).not.toBe(0);
    expect(snapshot.kpis.find((kpi) => kpi.key === "events")?.value).toBe(2);
  });
});
