import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createHarness, eventBody, type Harness } from "./harness";

/**
 * The vertical slice, end to end.
 *
 * webhook/API event → validate → normalize → store → queue → worker → detect →
 * signal → read back through the API. This is the test that proves the
 * architecture holds together; everything else is a detail of one layer.
 */

const BASE = "/api/v1";

let harness: Harness;

beforeEach(async () => {
  // A fresh application per test: the in-memory adapters hold state, and a
  // shared instance would let one test's events warm another's baselines.
  harness = await createHarness({ plan: "growth" });
});

afterEach(async () => {
  await harness.close();
});

function post(path: string, body: object) {
  return request(harness.app.getHttpServer())
    .post(`${BASE}${path}`)
    .set("X-API-Key", harness.apiKey)
    .send(body);
}

/** Establishes a period of normal behaviour so detectors have a baseline. */
async function warmBaseline(): Promise<void> {
  for (let round = 0; round < 8; round += 1) {
    for (let i = 0; i < 5; i += 1) {
      await post("/events", eventBody()).expect(202);
    }
    await harness.drain();
  }
}

describe("ingestion → detection → signals", () => {
  it("carries an event through the whole pipeline into a readable signal", async () => {
    // The detectors refuse to speak before they have a notion of normal, so a
    // healthy period has to exist first.
    await warmBaseline();

    // No signal yet — nothing has gone wrong.
    const quiet = await request(harness.app.getHttpServer())
      .get(`${BASE}/signals`)
      .set("X-API-Key", harness.apiKey)
      .expect(200);
    expect(quiet.body.data).toHaveLength(0);

    // Now a burst of failures on the same process.
    for (let i = 0; i < 15; i += 1) {
      await post("/events", eventBody({ outcome: "failure", durationMs: 900 })).expect(202);
    }
    await harness.drain();

    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/signals`)
      .set("X-API-Key", harness.apiKey)
      .expect(200);

    const signals = response.body.data as Array<Record<string, any>>;
    expect(signals.length).toBeGreaterThan(0);

    const signal = signals[0]!;
    expect(signal.category).toBe("failure-risk");
    expect(signal.processId).toBe("checkout");
    expect(signal.state).toBe("active");

    // The product's central rule: a conclusion never travels without evidence.
    expect(signal.evidence.length).toBeGreaterThan(0);
    for (const item of signal.evidence) {
      expect(typeof item.measurement).toBe("string");
      expect(Number.isFinite(item.value)).toBe(true);
    }

    // Uncertainty is reported, never hidden.
    expect(signal.confidence).toBeGreaterThan(0);
    expect(signal.confidence).toBeLessThan(1);
    expect(signal.risk.finalScore).toBeGreaterThan(0);
    expect(signal.risk.method).toBe("weighted-geometric-mean");
    expect(signal.hypotheses.length).toBeGreaterThan(0);

    // And it is retrievable individually with the same shape.
    const detail = await request(harness.app.getHttpServer())
      .get(`${BASE}/signals/${signal.id}`)
      .set("X-API-Key", harness.apiKey)
      .expect(200);
    expect(detail.body.data.id).toBe(signal.id);
  });

  it("reports no monetary impact when the organization configured no cost basis", async () => {
    await warmBaseline();
    for (let i = 0; i < 15; i += 1) {
      await post("/events", eventBody({ outcome: "failure" })).expect(202);
    }
    await harness.drain();

    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/signals`)
      .set("X-API-Key", harness.apiKey)
      .expect(200);

    const signal = (response.body.data as Array<Record<string, any>>)[0];
    expect(signal).toBeDefined();
    // A plausible-looking invented currency figure would be the most damaging
    // thing this system could do to its own credibility.
    expect(signal!.potentialImpact.amount).toBe(0);
    expect(signal!.impactStatement.length).toBeGreaterThan(0);
  });

  it("prices the impact once the organization has configured a cost basis", async () => {
    // The counterpart to the test above, and the reason `process_configs` is
    // read at all: the same failures, with a declared cost per failure, must
    // produce a currency figure rather than the conservative zero.
    harness.configureProcess({
      scopeKey: "process:checkout",
      displayName: "Checkout",
      businessImpact: 0.9,
      costPerFailure: 12.5,
      currency: "EUR",
    });

    await warmBaseline();
    for (let i = 0; i < 15; i += 1) {
      await post("/events", eventBody({ outcome: "failure" })).expect(202);
    }
    await harness.drain();

    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/signals`)
      .set("X-API-Key", harness.apiKey)
      .expect(200);

    const signal = (response.body.data as Array<Record<string, any>>)[0];
    expect(signal).toBeDefined();
    expect(signal!.potentialImpact.amount).toBeGreaterThan(0);
    expect(signal!.potentialImpact.currency).toBe("EUR");
    // The configured name replaces the one derived from the event stream.
    expect(signal!.processName).toBe("Checkout");
  });
});

describe("idempotency", () => {
  it("absorbs ten deliveries of one event into a single business effect", async () => {
    const body = eventBody({ sourceEventId: "evt-fixed-identifier" });

    const responses = [];
    for (let i = 0; i < 10; i += 1) {
      responses.push(await post("/events", body).expect(202));
    }

    const created = responses.filter((response) => response.body.data.duplicate === false);
    const duplicates = responses.filter((response) => response.body.data.duplicate === true);

    expect(created).toHaveLength(1);
    expect(duplicates).toHaveLength(9);

    // All ten resolve to the same stored event.
    const ids = new Set(responses.map((response) => response.body.data.eventId));
    expect(ids.size).toBe(1);

    // And only the first was queued: nine duplicates produced no work.
    const processed = await harness.drain();
    expect(processed).toBe(1);
  });

  it("treats re-serialised payloads with the same source id as one event", async () => {
    const first = await post(
      "/events",
      eventBody({ sourceEventId: "evt-stable", payload: { a: 1, b: 2 } }),
    ).expect(202);

    // Same identity, different key order and an extra field: the source event id
    // is authoritative, so this is still one event.
    const second = await post(
      "/events",
      eventBody({ sourceEventId: "evt-stable", payload: { b: 2, a: 1, c: 3 } }),
    ).expect(202);

    expect(first.body.data.duplicate).toBe(false);
    expect(second.body.data.duplicate).toBe(true);
    expect(second.body.data.eventId).toBe(first.body.data.eventId);
  });

  it("falls back to a content digest when the source supplies no event id", async () => {
    const body = eventBody({ timestamp: new Date().toISOString() });
    delete (body as Record<string, unknown>).sourceEventId;

    const first = await post("/events", body).expect(202);
    const second = await post("/events", body).expect(202);

    expect(first.body.data.duplicate).toBe(false);
    expect(second.body.data.duplicate).toBe(true);
  });
});

describe("tenant isolation", () => {
  it("does not let one organization read another's signals", async () => {
    await warmBaseline();
    for (let i = 0; i < 15; i += 1) {
      await post("/events", eventBody({ outcome: "failure" })).expect(202);
    }
    await harness.drain();

    const own = await request(harness.app.getHttpServer())
      .get(`${BASE}/signals`)
      .set("X-API-Key", harness.apiKey)
      .expect(200);
    const signalId = (own.body.data as Array<Record<string, any>>)[0]?.id;
    expect(signalId).toBeDefined();

    const { apiKey: otherKey } = await harness.addTenant("org_secondary");

    const otherList = await request(harness.app.getHttpServer())
      .get(`${BASE}/signals`)
      .set("X-API-Key", otherKey)
      .expect(200);
    expect(otherList.body.data).toHaveLength(0);

    // Reported as absent, never as forbidden: a 403 would confirm the id exists.
    const otherDetail = await request(harness.app.getHttpServer())
      .get(`${BASE}/signals/${signalId}`)
      .set("X-API-Key", otherKey)
      .expect(404);
    expect(otherDetail.body.error.code).toBe("signal_not_found");
  });

  it("ignores an organizationId supplied by the client", async () => {
    // The body is strict, so an attempt to declare tenancy is rejected outright
    // rather than silently ignored — the caller learns the field means nothing.
    const response = await post("/events", eventBody({ organizationId: "org_secondary" })).expect(
      422,
    );

    expect(response.body.error.code).toBe("invalid_payload");
  });
});

describe("authentication and authorization", () => {
  it("rejects a request with no credential", async () => {
    const response = await request(harness.app.getHttpServer())
      .post(`${BASE}/events`)
      .send(eventBody())
      .expect(401);
    expect(response.body.error.code).toBe("unauthenticated");
  });

  it("rejects an unknown key without revealing whether the prefix exists", async () => {
    const unknown = await request(harness.app.getHttpServer())
      .post(`${BASE}/events`)
      .set("X-API-Key", "iok_aabbccddeeff_totallywrongsecretvalue")
      .send(eventBody())
      .expect(401);

    const malformed = await request(harness.app.getHttpServer())
      .post(`${BASE}/events`)
      .set("X-API-Key", "not-even-a-key")
      .send(eventBody())
      .expect(401);

    expect(unknown.body.error.code).toBe("invalid_api_key");
    expect(malformed.body.error.code).toBe("invalid_api_key");
    expect(unknown.body.error.message).toBe(malformed.body.error.message);
  });

  it("enforces scopes declared on the endpoint", async () => {
    const readOnly = await createHarness({ scopes: ["signals:read"] });
    try {
      const response = await request(readOnly.app.getHttpServer())
        .post(`${BASE}/events`)
        .set("X-API-Key", readOnly.apiKey)
        .send(eventBody())
        .expect(403);

      expect(response.body.error.code).toBe("permission_denied");
    } finally {
      await readOnly.close();
    }
  });
});

describe("input validation", () => {
  it("rejects a body that does not match the event schema", async () => {
    const response = await post("/events", { nonsense: true }).expect(422);
    expect(response.body.error.code).toBe("invalid_payload");
    // The error names what was wrong so an integrator can fix it.
    expect(response.body.error.message).toContain("source");
  });

  it("rejects an event timestamped far in the future", async () => {
    const response = await post(
      "/events",
      eventBody({ timestamp: new Date(Date.now() + 3_600_000).toISOString() }),
    ).expect(422);

    expect(response.body.error.detail).toContain("lead server time");
  });

  it("rejects an unparseable timestamp", async () => {
    await post("/events", eventBody({ timestamp: "not-a-date" })).expect(422);
  });

  it("accepts epoch seconds, epoch milliseconds and ISO-8601 alike", async () => {
    const now = Date.now();
    await post("/events", eventBody({ timestamp: Math.floor(now / 1000) })).expect(202);
    await post("/events", eventBody({ timestamp: now })).expect(202);
    await post("/events", eventBody({ timestamp: new Date(now).toISOString() })).expect(202);
  });

  it("caps the page size a client can request", async () => {
    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/signals?limit=1000000`)
      .set("X-API-Key", harness.apiKey)
      .expect(400);

    expect(response.body.error.code).toBe("validation_failed");
  });

  it("never leaks a stack trace in an error body", async () => {
    const response = await post("/events", { nonsense: true }).expect(422);
    const serialised = JSON.stringify(response.body);

    expect(serialised).not.toContain("at ");
    expect(serialised).not.toMatch(/\.ts:\d+/);
    expect(response.body.error.requestId).toBeDefined();
  });
});

describe("health", () => {
  it("reports liveness without touching dependencies", async () => {
    await request(harness.app.getHttpServer()).get(`${BASE}/health/live`).expect(200);
  });

  it("reports readiness including dependency status", async () => {
    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/health/ready`)
      .expect(200);

    expect(response.body.status).toBe("ready");
    expect(response.body.dependencies.length).toBeGreaterThan(0);
  });
});
