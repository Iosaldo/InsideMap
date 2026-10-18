import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createHarness, type Harness } from "./harness";

/**
 * Simulations, end to end.
 *
 * The tests that matter most are the ones about refusal. A simulation engine
 * that always returns a smooth result is worse than none: an operator cannot
 * tell a projection built from a thousand observations from one built from
 * defaults, and will act on both.
 */

const BASE = "/api/v1";

let harness: Harness;

async function tokenFor(role: string, organizationId?: string): Promise<string> {
  const person = await harness.createUser({ role, organizationId });
  const session = await harness.signIn(person.email, person.password);
  return session.accessToken;
}

/** Enough observations to clear the model's minimum sample. */
async function ingestBaseline(count: number, durationMs = 200): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    await request(harness.app.getHttpServer())
      .post(`${BASE}/events`)
      .set("X-API-Key", harness.apiKey)
      .send({
        source: "checkout-service",
        eventType: "checkout.payment.completed",
        timestamp: new Date().toISOString(),
        outcome: "success",
        // A little spread, so the standard error is not degenerate.
        durationMs: durationMs + (i % 20),
        sourceEventId: `base-${i}`,
      })
      .expect((response) => {
        if (response.status >= 400) throw new Error(`ingest failed: ${response.status}`);
      });
  }
}

beforeEach(async () => {
  harness = await createHarness({
    scopes: ["events:write", "events:read", "signals:read", "simulations:read", "simulations:write"],
    plan: "growth",
  });
  harness.configureProcess({ scopeKey: "process:checkout", displayName: "Checkout", domain: "Revenue" });
});

afterEach(async () => {
  await harness.close();
});

describe("refusing to simulate", () => {
  it("refuses a preview for a process with no observed events", async () => {
    const token = await tokenFor("analyst");

    const response = await request(harness.app.getHttpServer())
      .post(`${BASE}/simulations/preview`)
      .set("Authorization", `Bearer ${token}`)
      .send({ processId: "checkout", trafficMultiplier: 2 })
      .expect(422);

    expect(response.body.error.detail).toContain("No events have been observed");
  });

  it("refuses a preview when the sample is too thin to mean anything", async () => {
    await ingestBaseline(5);
    const token = await tokenFor("analyst");

    const response = await request(harness.app.getHttpServer())
      .post(`${BASE}/simulations/preview`)
      .set("Authorization", `Bearer ${token}`)
      .send({ processId: "checkout", trafficMultiplier: 2 })
      .expect(422);

    // Distinct from "nothing observed": the operator can act on this by waiting.
    expect(response.body.error.detail).toContain("Only 5 observations");
  });

  it("stores a refused run as a failed simulation carrying its reason", async () => {
    const token = await tokenFor("analyst");

    const response = await request(harness.app.getHttpServer())
      .post(`${BASE}/simulations`)
      .set("Authorization", `Bearer ${token}`)
      .send({ processId: "checkout", trafficMultiplier: 2 })
      .expect(201);

    expect(response.body.data.status).toBe("failed");
    expect(response.body.data.failureReason).toContain("No events have been observed");
    // Nothing is invented to fill the gap.
    expect(response.body.data.metrics).toEqual([]);
    expect(response.body.data.verdict).toBeNull();
    expect(response.body.data.confidence).toBeNull();
  });
});

describe("projecting", () => {
  beforeEach(async () => {
    await ingestBaseline(60);
  });

  it("previews with a band and assumptions on every result", async () => {
    const token = await tokenFor("analyst");

    const response = await request(harness.app.getHttpServer())
      .post(`${BASE}/simulations/preview`)
      .set("Authorization", `Bearer ${token}`)
      .send({ processId: "checkout", trafficMultiplier: 1.5 })
      .expect(200);

    const { metrics, assumptions, confidence, verdict } = response.body.data;

    expect(assumptions.join(" ")).toContain("M/M/1");
    expect(confidence).toBeGreaterThan(0);
    expect(confidence).toBeLessThan(1);
    expect(verdict).toBeTruthy();

    // The band is what separates a projection from a measurement, and the
    // response-time metric must never ship without one.
    const responseTime = metrics.find((m: { key: string }) => m.key === "response-time");
    expect(responseTime.uncertainty).toBeGreaterThan(0);
  });

  it("marks throughput as an input rather than a projection", async () => {
    const token = await tokenFor("analyst");

    const response = await request(harness.app.getHttpServer())
      .post(`${BASE}/simulations/preview`)
      .set("Authorization", `Bearer ${token}`)
      .send({ processId: "checkout", trafficMultiplier: 2 })
      .expect(200);

    const throughput = response.body.data.metrics.find((m: { key: string }) => m.key === "throughput");
    // The scenario states the traffic; there is nothing uncertain about it.
    expect(throughput.uncertainty).toBe(0);
    expect(throughput.simulated).toBeCloseTo(throughput.baseline * 2, 1);
  });

  it("runs and stores a complete simulation with the levers that produced it", async () => {
    const token = await tokenFor("analyst");

    const response = await request(harness.app.getHttpServer())
      .post(`${BASE}/simulations`)
      .set("Authorization", `Bearer ${token}`)
      .send({ processId: "checkout", trafficMultiplier: 2, name: "Double traffic" })
      .expect(201);

    expect(response.body.data.status).toBe("complete");
    expect(response.body.data.name).toBe("Double traffic");
    expect(response.body.data.assumptions.length).toBeGreaterThan(0);

    const traffic = response.body.data.levers.find(
      (l: { kind: string }) => l.kind === "traffic-multiplier",
    );
    // The scenario is stored with the result, so a verdict can always be traced
    // back to the inputs that produced it.
    expect(traffic.value).toBe(2);
  });

  it("attributes the run to the session, not to the body", async () => {
    const person = await harness.createUser({ role: "analyst", email: "runner@example.test" });
    const session = await harness.signIn(person.email, person.password);

    const response = await request(harness.app.getHttpServer())
      .post(`${BASE}/simulations`)
      .set("Authorization", `Bearer ${session.accessToken}`)
      .send({ processId: "checkout", createdBy: "Someone Else" })
      .expect(201);

    expect(response.body.data.createdByName).not.toBe("Someone Else");
  });

  it("lists past simulations, newest first", async () => {
    const token = await tokenFor("analyst");

    await request(harness.app.getHttpServer())
      .post(`${BASE}/simulations`)
      .set("Authorization", `Bearer ${token}`)
      .send({ processId: "checkout", name: "First" })
      .expect(201);

    const second = await request(harness.app.getHttpServer())
      .post(`${BASE}/simulations`)
      .set("Authorization", `Bearer ${token}`)
      .send({ processId: "checkout", name: "Second" })
      .expect(201);

    const list = await request(harness.app.getHttpServer())
      .get(`${BASE}/simulations`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(list.body.data[0].id).toBe(second.body.data.id);
  });

  it("retrieves one by id, with its verdict intact", async () => {
    const token = await tokenFor("analyst");

    const created = await request(harness.app.getHttpServer())
      .post(`${BASE}/simulations`)
      .set("Authorization", `Bearer ${token}`)
      .send({ processId: "checkout", trafficMultiplier: 3 })
      .expect(201);

    const fetched = await request(harness.app.getHttpServer())
      .get(`${BASE}/simulations/${created.body.data.id}`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(fetched.body.data.verdict).toBe(created.body.data.verdict);
    expect(fetched.body.data.assumptions).toEqual(created.body.data.assumptions);
  });
});

describe("levers", () => {
  it("offers only levers the model actually implements", async () => {
    const token = await tokenFor("analyst");

    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/simulations/levers`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    const kinds = response.body.data.map((lever: { kind: string }) => lever.kind);

    expect(kinds).toContain("traffic-multiplier");
    expect(kinds).toContain("capacity-change");
    // A lever the model ignores would let an operator move it, see nothing
    // change, and conclude the change is safe.
    expect(kinds).not.toContain("retry-policy");
    expect(kinds).not.toContain("async-queue");
  });

  it("is not swallowed by the :id route", async () => {
    const token = await tokenFor("analyst");
    await request(harness.app.getHttpServer())
      .get(`${BASE}/simulations/levers`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);
  });
});

describe("validation and authorization", () => {
  it("rejects a scenario outside the range the levers expose", async () => {
    const token = await tokenFor("analyst");

    await request(harness.app.getHttpServer())
      .post(`${BASE}/simulations/preview`)
      .set("Authorization", `Bearer ${token}`)
      .send({ processId: "checkout", trafficMultiplier: 500 })
      .expect(400);
  });

  it("404s for a process that does not exist", async () => {
    const token = await tokenFor("analyst");

    await request(harness.app.getHttpServer())
      .post(`${BASE}/simulations`)
      .set("Authorization", `Bearer ${token}`)
      .send({ processId: "no-such-process" })
      .expect(404);
  });

  it("refuses an anonymous caller", async () => {
    await request(harness.app.getHttpServer()).get(`${BASE}/simulations`).expect(401);
  });

  it("refuses a viewer, who may not run simulations", async () => {
    const token = await tokenFor("viewer");
    await request(harness.app.getHttpServer())
      .get(`${BASE}/simulations`)
      .set("Authorization", `Bearer ${token}`)
      .expect(403);
  });

  it("refuses a machine credential on the run endpoint", async () => {
    await request(harness.app.getHttpServer())
      .post(`${BASE}/simulations`)
      .set("X-API-Key", harness.apiKey)
      .send({ processId: "checkout" })
      .expect(403);
  });
});

describe("organization isolation", () => {
  const OTHER_ORG = "org_other_sim";

  it("does not expose or simulate another organization's process", async () => {
    harness.configureProcess({
      scopeKey: "process:secret",
      displayName: "Secret Process",
      organizationId: OTHER_ORG,
    });

    const outsider = await tokenFor("analyst");

    // The process is invisible, so a simulation against it is a 404 — the same
    // answer an id that exists nowhere gets.
    await request(harness.app.getHttpServer())
      .post(`${BASE}/simulations`)
      .set("Authorization", `Bearer ${outsider}`)
      .send({ processId: "secret" })
      .expect(404);

    await request(harness.app.getHttpServer())
      .post(`${BASE}/simulations/preview`)
      .set("Authorization", `Bearer ${outsider}`)
      .send({ processId: "secret" })
      .expect(404);
  });

  it("does not list another organization's simulations", async () => {
    await ingestBaseline(40);

    const insider = await tokenFor("analyst");
    const created = await request(harness.app.getHttpServer())
      .post(`${BASE}/simulations`)
      .set("Authorization", `Bearer ${insider}`)
      .send({ processId: "checkout", name: "Private scenario" })
      .expect(201);

    const outsider = await tokenFor("analyst", OTHER_ORG);

    const list = await request(harness.app.getHttpServer())
      .get(`${BASE}/simulations`)
      .set("Authorization", `Bearer ${outsider}`)
      .expect(200);

    expect(JSON.stringify(list.body)).not.toContain("Private scenario");

    await request(harness.app.getHttpServer())
      .get(`${BASE}/simulations/${created.body.data.id}`)
      .set("Authorization", `Bearer ${outsider}`)
      .expect(404);
  });
});
