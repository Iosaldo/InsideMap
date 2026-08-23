import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createHarness, type Harness } from "./harness";

/**
 * The processes API, end to end.
 *
 * Two things are being proved here and they are of different kinds. The first
 * is ordinary: filters filter, sorts sort, a missing process is a 404. The
 * second is the product invariant — a process the platform cannot see must be
 * reported as unseen, with nulls and a reason, never as a healthy zero. A
 * regression in the first is a bug; a regression in the second is the platform
 * lying about a customer's operation.
 */

const BASE = "/api/v1";

let harness: Harness;

/** Signs in a person and returns the bearer token their session issues. */
async function tokenFor(role: string, organizationId?: string): Promise<string> {
  const person = await harness.createUser({ role, organizationId });
  const session = await harness.signIn(person.email, person.password);
  return session.accessToken;
}

async function ingest(
  apiKey: string,
  event: {
    eventType: string;
    outcome?: "success" | "failure" | "degraded" | "timeout";
    durationMs?: number;
    timestamp?: string;
    sourceEventId?: string;
  },
): Promise<void> {
  await request(harness.app.getHttpServer())
    .post(`${BASE}/events`)
    .set("X-API-Key", apiKey)
    .send({
      source: "checkout-service",
      eventType: event.eventType,
      timestamp: event.timestamp ?? new Date().toISOString(),
      outcome: event.outcome ?? "success",
      durationMs: event.durationMs ?? 200,
      ...(event.sourceEventId ? { sourceEventId: event.sourceEventId } : {}),
    })
    .expect((response) => {
      if (response.status >= 400) {
        throw new Error(`ingest failed: ${response.status} ${JSON.stringify(response.body)}`);
      }
    });
}

beforeAll(async () => {
  harness = await createHarness({
    scopes: ["events:write", "events:read", "signals:read", "processes:read"],
  });
});

afterAll(async () => {
  await harness.close();
});

describe("GET /processes", () => {
  it("reports a process that has never reported as unknown, not as healthy", async () => {
    harness.configureProcess({ scopeKey: "process:dormant", displayName: "Dormant", domain: "Ops" });

    const token = await tokenFor("owner");
    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/processes`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    const dormant = response.body.data.find((p: { slug: string }) => p.slug === "dormant");

    expect(dormant).toBeDefined();
    expect(dormant.status).toBe("unknown");
    expect(dormant.unknownReason).toBe("no_events_observed");

    // Every measured field is absent rather than zero. A zero here renders as a
    // real reading and is indistinguishable from a process that genuinely
    // handled nothing successfully.
    expect(dormant.healthScore).toBeNull();
    expect(dormant.errorRatePct).toBeNull();
    expect(dormant.throughputPerMin).toBeNull();
    expect(dormant.avgDurationMs).toBeNull();
    expect(dormant.p95DurationMs).toBeNull();
    expect(dormant.volume24h).toBeNull();
    expect(dormant.lastEventAt).toBeNull();
  });

  it("measures a process that is reporting", async () => {
    harness.configureProcess({ scopeKey: "process:checkout", displayName: "Checkout", domain: "Revenue" });

    for (let i = 0; i < 8; i += 1) {
      await ingest(harness.apiKey, {
        eventType: "checkout.payment.completed",
        durationMs: 100 + i,
        sourceEventId: `ok-${i}`,
      });
    }
    await ingest(harness.apiKey, {
      eventType: "checkout.payment.completed",
      outcome: "failure",
      durationMs: 900,
      sourceEventId: "bad-1",
    });

    const token = await tokenFor("owner");
    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/processes`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    const checkout = response.body.data.find((p: { slug: string }) => p.slug === "checkout");

    expect(checkout.status).not.toBe("unknown");
    expect(checkout.volume24h).toBe(9);
    expect(checkout.errorRatePct).toBeCloseTo((1 / 9) * 100, 5);
    expect(checkout.avgDurationMs).toBeGreaterThan(0);
    expect(checkout.lastEventAt).toBeGreaterThan(0);
  });

  it("reports no SLA compliance figure when no SLA was declared", async () => {
    const token = await tokenFor("owner");
    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/processes`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    const checkout = response.body.data.find((p: { slug: string }) => p.slug === "checkout");

    // Not 0: a process with no target has not breached one, and 0% compliance
    // would invent a breach out of an absent requirement.
    expect(checkout.slaCompliancePct).toBeNull();
  });

  it("filters by status, so unknown processes can be found deliberately", async () => {
    const token = await tokenFor("owner");
    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/processes?statuses=unknown`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(response.body.data.length).toBeGreaterThan(0);
    for (const process of response.body.data) expect(process.status).toBe("unknown");
  });

  it("searches by name, slug and domain", async () => {
    const token = await tokenFor("owner");
    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/processes?search=revenue`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(response.body.data.map((p: { slug: string }) => p.slug)).toContain("checkout");
  });

  it("sorts unknown processes last, whichever direction is asked for", async () => {
    const token = await tokenFor("owner");

    for (const direction of ["asc", "desc"] as const) {
      const response = await request(harness.app.getHttpServer())
        .get(`${BASE}/processes?sortKey=healthScore&sortDirection=${direction}`)
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      const statuses: string[] = response.body.data.map((p: { status: string }) => p.status);
      const firstUnknown = statuses.indexOf("unknown");
      const lastKnown = statuses.map((s) => s !== "unknown").lastIndexOf(true);

      // An unknown sorted as if it were zero would head an ascending health
      // list, where an operator reads the top as "worst performing" rather than
      // "not measured".
      if (firstUnknown !== -1 && lastKnown !== -1) expect(firstUnknown).toBeGreaterThan(lastKnown);
    }
  });

  it("rejects a query it does not understand rather than ignoring it", async () => {
    const token = await tokenFor("owner");
    await request(harness.app.getHttpServer())
      .get(`${BASE}/processes?statuses=made-up`)
      .set("Authorization", `Bearer ${token}`)
      .expect(400);
  });
});

describe("GET /processes/domains and /processes/options", () => {
  it("lists distinct domains", async () => {
    const token = await tokenFor("owner");
    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/processes/domains`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    // Proves these are not swallowed by the `:id` route, which would 404.
    expect(response.body.data).toContain("Revenue");
    expect(response.body.data).toContain("Ops");
  });

  it("lists options without the full summary payload", async () => {
    const token = await tokenFor("owner");
    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/processes/options`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(Object.keys(response.body.data[0]).sort()).toEqual(["id", "name", "status"]);
  });
});

describe("GET /processes/:id", () => {
  it("resolves by slug and by scope key alike", async () => {
    const token = await tokenFor("owner");

    for (const identifier of ["checkout", "process:checkout"]) {
      const response = await request(harness.app.getHttpServer())
        .get(`${BASE}/processes/${encodeURIComponent(identifier)}`)
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      expect(response.body.data.slug).toBe("checkout");
    }
  });

  it("reports dependencies as unmeasured rather than assuming they are fine", async () => {
    const token = await tokenFor("owner");
    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/processes/checkout`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    for (const dependency of response.body.data.dependencies) {
      expect(dependency.status).toBe("unknown");
      expect(dependency.latencyMs).toBeNull();
    }
  });

  it("404s for a process that does not exist", async () => {
    const token = await tokenFor("owner");
    await request(harness.app.getHttpServer())
      .get(`${BASE}/processes/no-such-process`)
      .set("Authorization", `Bearer ${token}`)
      .expect(404);
  });

  it("rejects an identifier that is not one", async () => {
    const token = await tokenFor("owner");
    await request(harness.app.getHttpServer())
      .get(`${BASE}/processes/${encodeURIComponent("../../etc/passwd")}`)
      .set("Authorization", `Bearer ${token}`)
      .expect((response) => {
        if (![400, 404].includes(response.status)) {
          throw new Error(`expected a refusal, got ${response.status}`);
        }
      });
  });
});

describe("authorization", () => {
  it("refuses an anonymous caller", async () => {
    await request(harness.app.getHttpServer()).get(`${BASE}/processes`).expect(401);
  });

  it("admits a viewer, who may read but is granted nothing more", async () => {
    const token = await tokenFor("viewer");
    await request(harness.app.getHttpServer())
      .get(`${BASE}/processes`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);
  });
});

/**
 * The test the spec calls critical.
 *
 * Every object-level route is exercised with an identifier that genuinely
 * exists — in another tenant. A 404 here is the correct answer and a 200 is a
 * broken-object-level-authorization bug, the most common serious flaw in
 * multi-tenant APIs.
 */
describe("organization isolation", () => {
  const OTHER_ORG = "org_intruder_target";

  it("does not leak another organization's processes through any route", async () => {
    harness.configureProcess({
      scopeKey: "process:secret",
      displayName: "Secret Process",
      domain: "Confidential",
      organizationId: OTHER_ORG,
    });

    const outsider = await tokenFor("owner");

    // The list must not contain it at all.
    const list = await request(harness.app.getHttpServer())
      .get(`${BASE}/processes`)
      .set("Authorization", `Bearer ${outsider}`)
      .expect(200);

    expect(list.body.data.map((p: { slug: string }) => p.slug)).not.toContain("secret");
    expect(JSON.stringify(list.body)).not.toContain("Secret Process");

    // Nor must its domain appear in the filter list, which would disclose that
    // a tenant called "Confidential" exists.
    const domains = await request(harness.app.getHttpServer())
      .get(`${BASE}/processes/domains`)
      .set("Authorization", `Bearer ${outsider}`)
      .expect(200);

    expect(domains.body.data).not.toContain("Confidential");

    // And every object route must refuse the real identifier.
    for (const path of [
      `${BASE}/processes/secret`,
      `${BASE}/processes/process:secret`,
      `${BASE}/processes/secret/graph`,
      `${BASE}/processes/${encodeURIComponent(`pcfg_${OTHER_ORG}_secret`)}`,
      `${BASE}/processes/${encodeURIComponent(`pcfg_${OTHER_ORG}_secret`)}/graph`,
    ]) {
      await request(harness.app.getHttpServer())
        .get(path)
        .set("Authorization", `Bearer ${outsider}`)
        .expect(404);
    }
  });

  it("answers identically for a foreign process and one that does not exist", async () => {
    const outsider = await tokenFor("owner");

    const foreign = await request(harness.app.getHttpServer())
      .get(`${BASE}/processes/secret`)
      .set("Authorization", `Bearer ${outsider}`)
      .expect(404);

    const absent = await request(harness.app.getHttpServer())
      .get(`${BASE}/processes/definitely-not-a-process`)
      .set("Authorization", `Bearer ${outsider}`)
      .expect(404);

    // Any difference here confirms that the foreign id is real, which is a
    // disclosure in itself.
    expect(foreign.body.error.code).toBe(absent.body.error.code);
    expect(foreign.body.error.message).toBe(absent.body.error.message);
  });
});
