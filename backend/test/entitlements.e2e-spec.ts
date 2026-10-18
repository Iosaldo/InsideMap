import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { RetentionService } from "../src/modules/entitlements/retention.service";
import { PLAN_LIMITS } from "../src/modules/entitlements/plan-limits";
import { createHarness, eventBody, type Harness } from "./harness";

/**
 * Plan limits, end to end.
 *
 * The handlers under test never mention `"enterprise"`. They ask the
 * entitlement module, and these tests prove the map actually bites: a trial
 * org cannot invite past its seat cap, cannot connect past its integration
 * cap, cannot keep events past its retention, and is ingest-limited below the
 * process ceiling the harness sets.
 */

const BASE = "/api/v1";

let harness: Harness;

async function ownerSession() {
  const person = await harness.createUser({ role: "owner" });
  const session = await harness.signIn(person.email, person.password);
  return { ...person, ...session };
}

beforeEach(async () => {
  harness = await createHarness({
    scopes: [
      "events:write",
      "events:read",
      "signals:read",
      "members:read",
      "members:write",
      "integrations:read",
      "integrations:write",
      "audit:read",
    ],
  });
});

afterEach(async () => {
  await harness.close();
});

describe("member seats", () => {
  it("refuses an invite that would exceed the plan", async () => {
    const owner = await ownerSession();
    const cap = PLAN_LIMITS.free.members!;

    // Owner already occupies one seat.
    for (let i = 0; i < cap - 1; i += 1) {
      await request(harness.app.getHttpServer())
        .post(`${BASE}/members`)
        .set("Authorization", `Bearer ${owner.accessToken}`)
        .send({ email: `seat${i}@example.test`, name: `Seat ${i}`, role: "viewer" })
        .expect(201);
    }

    const refused = await request(harness.app.getHttpServer())
      .post(`${BASE}/members`)
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .send({ email: "over@example.test", name: "Over Cap", role: "viewer" })
      .expect(403);

    expect(refused.body.error.code).toBe("entitlement_limit_reached");
    expect(refused.body.error.detail).toContain(String(cap));
  });
});

describe("integration slots", () => {
  it("refuses a connect that would exceed the plan", async () => {
    const owner = await ownerSession();
    const cap = PLAN_LIMITS.free.integrations!;

    for (let i = 0; i < cap; i += 1) {
      harness.seedIntegration({ id: `int_slot_${i}`, vendor: `seeded-${i}` });
    }

    const refused = await request(harness.app.getHttpServer())
      .post(`${BASE}/integrations`)
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .send({ vendor: "stripe" })
      .expect(403);

    expect(refused.body.error.code).toBe("entitlement_limit_reached");
  });
});

describe("ingest budget", () => {
  it("binds ingest to the plan, not only the process ceiling", async () => {
    const cap = PLAN_LIMITS.free.eventsPerMinute;

    for (let i = 0; i < cap; i += 1) {
      await request(harness.app.getHttpServer())
        .post(`${BASE}/events`)
        .set("X-API-Key", harness.apiKey)
        .send(eventBody({ sourceEventId: `ingest-${i}` }))
        .expect(202);
    }

    const refused = await request(harness.app.getHttpServer())
      .post(`${BASE}/events`)
      .set("X-API-Key", harness.apiKey)
      .send(eventBody({ sourceEventId: "ingest-over" }))
      .expect(429);

    expect(refused.body.error.code).toBe("rate_limited");
  });
});

describe("retention", () => {
  it("deletes events older than the effective window and never touches audit", async () => {
    const owner = await ownerSession();

    await request(harness.app.getHttpServer())
      .patch(`${BASE}/settings`)
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .send({ eventRetentionDays: 1 })
      .expect(200);

    await harness.seedEvents({ count: 3, spacingMs: 1 });
    expect(await countEvents()).toBe(3);

    harness.advanceClock(2 * 24 * 60 * 60 * 1000);

    const retention = harness.app.get(RetentionService);
    const purged = await retention.purgeOrganization(harness.organizationId);
    expect(purged.eventsDeleted).toBe(3);
    expect(await countEvents()).toBe(0);

    // The access token minted before the jump is expired; a new session is not.
    const stillHere = await harness.signIn(owner.email, owner.password);

    const audit = await request(harness.app.getHttpServer())
      .get(`${BASE}/audit`)
      .set("Authorization", `Bearer ${stillHere.accessToken}`)
      .expect(200);

    expect(audit.body.data.items.length).toBeGreaterThan(0);
  });

  it("refuses a retention longer than the plan cap", async () => {
    const owner = await ownerSession();
    const cap = PLAN_LIMITS.free.eventRetentionDays;

    const refused = await request(harness.app.getHttpServer())
      .patch(`${BASE}/settings`)
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .send({ eventRetentionDays: cap + 1 })
      .expect(400);

    expect(refused.body.error.detail).toContain(String(cap));
  });
});

async function countEvents(): Promise<number> {
  const response = await request(harness.app.getHttpServer())
    .get(`${BASE}/events`)
    .set("X-API-Key", harness.apiKey)
    .expect(200);
  return (response.body.data as unknown[]).length;
}
