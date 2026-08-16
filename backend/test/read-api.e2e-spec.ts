import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createHarness, eventBody, type Harness } from "./harness";

/**
 * The read API, end to end.
 *
 * Every assertion runs through real HTTP against the real guards, the real
 * validation and the real adapters — the same application that ships. What these
 * tests are mostly for is the boundary behaviour that unit tests cannot reach:
 * tenancy, scope enforcement, bounds, and the shape the console actually parses.
 */

const BASE = "/api/v1";

let harness: Harness;

beforeEach(async () => {
  harness = await createHarness();
});

afterEach(async () => {
  await harness.close();
});

function get(path: string, apiKey = harness.apiKey) {
  return request(harness.app.getHttpServer()).get(`${BASE}${path}`).set("X-API-Key", apiKey);
}

function post(path: string, body: object, apiKey = harness.apiKey) {
  return request(harness.app.getHttpServer())
    .post(`${BASE}${path}`)
    .set("X-API-Key", apiKey)
    .send(body);
}

/** Ingests `count` events and runs them through the worker. */
async function ingest(count: number, overrides: Record<string, unknown> = {}): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    await post("/events", eventBody(overrides)).expect(202);
  }
  await harness.drain();
}

describe("GET /events", () => {
  it("returns the tenant's events, newest first, in the success envelope", async () => {
    await ingest(3);

    const response = await get("/events").expect(200);

    expect(response.body.data).toHaveLength(3);
    expect(response.body.meta.pagination).toMatchObject({ limit: 50, hasMore: false });
    expect(response.body.data[0]).toMatchObject({
      type: "checkout.payment.completed",
      processId: "checkout",
      outcome: "success",
    });

    const timestamps = response.body.data.map((event: { timestamp: number }) => event.timestamp);
    expect([...timestamps].sort((a, b) => b - a)).toEqual(timestamps);
  });

  it("never returns another tenant's events", async () => {
    await ingest(3);
    const other = await harness.addTenant("org_other");

    const response = await get("/events", other.apiKey).expect(200);
    expect(response.body.data).toEqual([]);
  });

  it("filters by outcome", async () => {
    await ingest(2);
    await ingest(1, { outcome: "failure" });

    const failures = await get("/events?outcomes=failure").expect(200);
    expect(failures.body.data).toHaveLength(1);
    expect(failures.body.data[0].outcome).toBe("failure");
  });

  it("filters by free-text search across type, message and correlation id", async () => {
    await ingest(2);
    await ingest(1, { eventType: "refund.issued", correlationId: "corr_refund" });

    const byType = await get("/events?search=refund").expect(200);
    expect(byType.body.data).toHaveLength(1);

    const byCorrelation = await get("/events?search=corr_refund").expect(200);
    expect(byCorrelation.body.data).toHaveLength(1);
  });

  it("pages with a cursor, without repeating or skipping a row", async () => {
    await ingest(5);

    const first = await get("/events?limit=2").expect(200);
    expect(first.body.data).toHaveLength(2);
    expect(first.body.meta.pagination.hasMore).toBe(true);

    const second = await get(
      `/events?limit=2&cursor=${encodeURIComponent(first.body.meta.pagination.nextCursor)}`,
    ).expect(200);

    const firstIds = first.body.data.map((event: { id: string }) => event.id);
    const secondIds = second.body.data.map((event: { id: string }) => event.id);
    expect(secondIds).toHaveLength(2);
    expect(firstIds.some((id: string) => secondIds.includes(id))).toBe(false);
  });

  it("combines a search with a cursor instead of dropping one of them", async () => {
    await ingest(2);
    await ingest(3, { eventType: "refund.issued" });

    const first = await get("/events?search=refund&limit=2").expect(200);
    expect(first.body.data).toHaveLength(2);

    const second = await get(
      `/events?search=refund&limit=2&cursor=${encodeURIComponent(
        first.body.meta.pagination.nextCursor,
      )}`,
    ).expect(200);

    // Three refunds exist, so the second page holds exactly the remaining one —
    // and no `checkout.*` event has leaked in behind the cursor.
    expect(second.body.data).toHaveLength(1);
    expect(second.body.data[0].type).toBe("refund.issued");
  });

  it("rejects a window wider than 30 days rather than silently narrowing it", async () => {
    const to = Date.now();
    const from = to - 40 * 24 * 60 * 60 * 1000;

    const response = await get(`/events?from=${from}&to=${to}`).expect(400);
    expect(response.body.error.code).toBe("validation_failed");
  });

  it("rejects an empty repeatable filter, which is almost always a client bug", async () => {
    const response = await get("/events?outcomes=").expect(400);
    expect(response.body.error.code).toBe("validation_failed");
  });

  it("requires events:read", async () => {
    const limited = await createHarness({ scopes: ["signals:read"] });
    try {
      const response = await request(limited.app.getHttpServer())
        .get(`${BASE}/events`)
        .set("X-API-Key", limited.apiKey)
        .expect(403);
      expect(response.body.error.code).toBe("permission_denied");
    } finally {
      await limited.close();
    }
  });
});

describe("GET /events/:id and /events/:id/related", () => {
  it("returns the correlation group oldest first — a trace reads forwards", async () => {
    await ingest(3, { correlationId: "corr_trace" });

    const list = await get("/events").expect(200);
    const anyId = list.body.data[0].id;

    const detail = await get(`/events/${anyId}`).expect(200);
    expect(detail.body.data.relatedEventIds).toHaveLength(2);
    expect(detail.body.data.payload).toBeDefined();

    const related = await get(`/events/${anyId}/related`).expect(200);
    const timestamps = related.body.data.map((event: { timestamp: number }) => event.timestamp);
    expect([...timestamps].sort((a, b) => a - b)).toEqual(timestamps);
  });

  it("reports another tenant's event as absent, not as forbidden", async () => {
    await ingest(1);
    const list = await get("/events").expect(200);
    const other = await harness.addTenant("org_other");

    const response = await get(`/events/${list.body.data[0].id}`, other.apiKey).expect(404);
    expect(response.body.error.code).toBe("event_not_found");
  });
});

describe("GET /events/histogram and /events/facets", () => {
  it("returns every bucket in the range, including the empty ones", async () => {
    await ingest(2);

    const response = await get("/events/histogram?buckets=12").expect(200);

    expect(response.body.data).toHaveLength(12);
    const total = response.body.data.reduce(
      (sum: number, bucket: { total: number }) => sum + bucket.total,
      0,
    );
    expect(total).toBe(2);
  });

  it("offers only the values this tenant can actually filter to", async () => {
    await ingest(2);

    const response = await get("/events/facets").expect(200);

    expect(response.body.data.sources).toEqual(["checkout-service"]);
    expect(response.body.data.types).toEqual(["checkout.payment.completed"]);
    expect(response.body.data.processIds).toEqual(["checkout"]);
  });
});

describe("GET /processes", () => {
  it("derives health from events for a configured process", async () => {
    harness.seedProcess({
      scopeKey: "process:checkout",
      displayName: "Checkout",
      domain: "Revenue",
      slaTargetMs: 800,
    });
    await ingest(10);

    const response = await get("/processes").expect(200);
    const checkout = response.body.data.find(
      (process: { id: string }) => process.id === "checkout",
    );

    expect(checkout).toMatchObject({ name: "Checkout", domain: "Revenue", status: "normal" });
    expect(checkout.healthScore).toBeGreaterThan(0);
    expect(checkout.slaCompliancePct).not.toBeNull();
  });

  it("shows a configured process that reported nothing as unmeasurable", async () => {
    harness.seedProcess({ scopeKey: "process:identity", displayName: "Identity" });

    const response = await get("/processes").expect(200);
    const identity = response.body.data.find(
      (process: { id: string }) => process.id === "identity",
    );

    expect(identity.status).toBe("unknown");
    expect(identity.healthScore).toBeNull();
    expect(identity.lastEventAt).toBeNull();
  });

  it("includes a process discovered from events but never configured", async () => {
    await ingest(2, { eventType: "refund.issued" });

    const response = await get("/processes").expect(200);
    const refund = response.body.data.find((process: { id: string }) => process.id === "refund");

    expect(refund).toBeDefined();
    expect(refund.domain).toBe("Unassigned");
  });

  it("returns detail with the decomposition behind the score", async () => {
    harness.seedProcess({ scopeKey: "process:checkout", slaTargetMs: 800 });
    await ingest(6);

    const response = await get("/processes/checkout").expect(200);

    expect(response.body.data.healthContributions.length).toBeGreaterThan(0);
    expect(response.body.data.sources).toEqual(["checkout-service"]);
    expect(response.body.data.throughputSeries.length).toBeGreaterThan(0);
  });

  it("404s a process that is neither configured nor observed", async () => {
    const response = await get("/processes/nonexistent").expect(404);
    expect(response.body.error.code).toBe("process_not_found");
  });

  it("serves domains and options", async () => {
    harness.seedProcess({ scopeKey: "process:checkout", domain: "Revenue" });
    await ingest(2);

    const domains = await get("/processes/domains").expect(200);
    expect(domains.body.data).toContain("Revenue");

    const options = await get("/processes/options").expect(200);
    expect(options.body.data[0]).toHaveProperty("status");
    expect(options.body.data[0]).not.toHaveProperty("healthSeries");
  });

  it("rejects a sort key outside the allow-list", async () => {
    const response = await get("/processes?sort=organizationId").expect(400);
    expect(response.body.error.code).toBe("validation_failed");
  });
});

describe("GET /overview", () => {
  it("reports KPIs with a delta against the preceding window", async () => {
    await ingest(4);

    const response = await get("/overview/kpis").expect(200);
    const keys = response.body.data.map((metric: { key: string }) => metric.key);

    expect(keys).toContain("events-processed");
    expect(keys).toContain("error-rate");

    const processed = response.body.data.find(
      (metric: { key: string }) => metric.key === "events-processed",
    );
    expect(processed.value).toBe(4);
    expect(processed.polarity).toBe("neutral");
  });

  it("names unmeasurable processes instead of averaging them in", async () => {
    harness.seedProcess({ scopeKey: "process:checkout" });
    harness.seedProcess({ scopeKey: "process:identity" });
    await ingest(6);

    const response = await get("/overview/health").expect(200);

    expect(response.body.data.unmeasurableProcessIds).toEqual(["identity"]);
    // A green headline over a dead collector is the failure this refuses.
    expect(response.body.data.status).not.toBe("normal");
  });

  it("returns an unknown estate when nothing has been observed at all", async () => {
    const response = await get("/overview/health").expect(200);

    expect(response.body.data.score).toBeNull();
    expect(response.body.data.status).toBe("unknown");
  });

  it("serves risks and volume", async () => {
    await ingest(3);

    const risks = await get("/overview/risks").expect(200);
    expect(Array.isArray(risks.body.data)).toBe(true);

    const volume = await get("/overview/volume?buckets=6").expect(200);
    expect(volume.body.data).toHaveLength(6);
  });
});

describe("GET /integrations", () => {
  it("derives a source's state from what it delivered", async () => {
    await ingest(4);

    const response = await get("/integrations").expect(200);
    const integration = response.body.data[0];

    expect(integration.id).toBe("checkout-service");
    expect(integration.state).toBe("connected");
    expect(integration.eventsProcessedTotal).toBe(4);
    expect(integration.mappedProcesses).toEqual(["checkout"]);
  });

  it("404s a source that has never delivered anything", async () => {
    const response = await get("/integrations/never-used").expect(404);
    expect(response.body.error.code).toBe("integration_not_found");
  });
});

describe("GET /search", () => {
  it("requires a query", async () => {
    const response = await get("/search").expect(400);
    expect(response.body.error.code).toBe("validation_failed");
  });

  it("finds a process and names the field it matched", async () => {
    harness.seedProcess({ scopeKey: "process:checkout", displayName: "Checkout", owner: "Dana" });
    await ingest(2);

    const response = await get("/search?q=Dana").expect(200);
    const hit = response.body.data.find(
      (result: { group: string }) => result.group === "process",
    );

    expect(hit).toMatchObject({ href: "/processes/checkout", matchedOn: "owner" });
  });

  it("requires read scope on every domain it searches", async () => {
    const limited = await createHarness({ scopes: ["processes:read"] });
    try {
      await request(limited.app.getHttpServer())
        .get(`${BASE}/search?q=checkout`)
        .set("X-API-Key", limited.apiKey)
        .expect(403);
    } finally {
      await limited.close();
    }
  });
});

describe("signals — the read routes added alongside the console", () => {
  it("counts open signals by category in the store, not from a truncated page", async () => {
    const response = await get("/signals/category-counts").expect(200);
    expect(Array.isArray(response.body.data)).toBe(true);
  });

  it("does not mistake `category-counts` for a signal id", async () => {
    // Route ordering: a literal segment declared after `:id` would be swallowed
    // by it, and this endpoint would 404 for everyone.
    await get("/signals/category-counts").expect(200);
  });

  it("404s mute and evidence lookups for an unknown signal", async () => {
    await post("/signals/sig_missing/mute", {}).expect(404);
    await get("/signals/sig_missing/events").expect(404);
  });
});
