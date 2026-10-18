import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../infrastructure/net/ssrf", () => ({
  assertPublicHttpsUrl: async () => undefined,
}));

import { AppConfigService } from "../../config/config.service";
import { CircuitBreaker, outboundCircuitKey } from "../../infrastructure/resilience/circuit-breaker";
import type { Signal } from "../../domain/signals/signal";
import type { Clock, DeliverableWebhook, IdGenerator, NotificationRepository, WebhookRepository } from "../../ports";
import { SignalDispatcherService } from "./signal-dispatcher.service";

function destination(id: string): DeliverableWebhook {
  return {
    id,
    url: `https://hooks.example/${id}`,
    format: "generic",
    secret: "whsec_test",
  };
}

function signal(): Signal {
  return {
    id: "sig_1",
    organizationId: "org_1",
    processConfigId: null,
    processName: "Checkout",
    title: "Error rate above baseline",
    summary: "Failures rose.",
    severity: "high",
    category: "anomaly",
    state: "active",
    confidence: 0.9,
    detectedAt: 1,
    evidence: [],
    hypothesis: { statement: "", because: [] },
    recommendations: [],
    impact: null,
    score: { value: 80, band: "high", drivers: [] },
    acknowledgedAt: null,
    resolvedAt: null,
    mutedUntil: null,
  } as unknown as Signal;
}

function makeDispatcher(input: {
  destinations: DeliverableWebhook[];
  circuits?: CircuitBreaker;
  inFlight?: string;
}) {
  const config = new AppConfigService({
    NODE_ENV: "test",
    PERSISTENCE_DRIVER: "memory",
    STREAM_DRIVER: "memory",
    OUTBOUND_TIMEOUT_MS: "80",
    OUTBOUND_MAX_IN_FLIGHT: input.inFlight ?? "2",
    CONSOLE_URL: "https://console.example",
  });

  const notifications = { create: async () => undefined } as unknown as NotificationRepository;
  const recordDelivery = vi.fn(async () => undefined);
  const webhooks = {
    listDeliverable: async () => input.destinations,
    recordDelivery,
  } as unknown as WebhookRepository;

  const clock: Clock = { now: () => Date.now() };
  const ids = { generate: () => "id" } as unknown as IdGenerator;
  const circuits = input.circuits ?? new CircuitBreaker();

  return {
    dispatcher: new SignalDispatcherService(config, notifications, webhooks, clock, ids, circuits),
    circuits,
    recordDelivery,
  };
}

describe("SignalDispatcherService", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("caps in-flight deliveries rather than posting one after another", async () => {
    const inFlight: number[] = [];
    let peak = 0;

    vi.stubGlobal("fetch", async () => {
      inFlight.push(1);
      peak = Math.max(peak, inFlight.length);
      await new Promise((resolve) => setTimeout(resolve, 40));
      inFlight.pop();
      return new Response("ok", { status: 200 });
    });

    const { dispatcher } = makeDispatcher({
      destinations: [destination("a"), destination("b"), destination("c"), destination("d")],
      inFlight: "2",
    });

    await dispatcher.announce([signal()]);

    expect(peak).toBe(2);
  });

  it("skips a destination whose circuit is open", async () => {
    const fetchMock = vi.fn(async () => new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const circuits = new CircuitBreaker();
    circuits.trip(outboundCircuitKey("dead"), Date.now(), 60_000);

    const { dispatcher, recordDelivery } = makeDispatcher({
      destinations: [destination("dead"), destination("live")],
      circuits,
    });

    await dispatcher.announce([signal()]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const posted = (fetchMock.mock.calls as unknown as Array<[unknown]>).map(([url]) =>
      String(url ?? ""),
    );
    expect(posted.some((url) => url.includes("/live"))).toBe(true);
    expect(posted.some((url) => url.includes("/dead"))).toBe(false);
    expect(recordDelivery).toHaveBeenCalledTimes(1);
  });
});
