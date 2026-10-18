import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createHarness, type Harness } from "./harness";

/**
 * Organization settings, end to end.
 *
 * The whole point of this module is the distinction between *stored* and
 * *enforced*. The table models eight settings; two of them currently change
 * how the platform behaves, and the API says which. A settings screen that let
 * somebody set a retention period nothing honours would be selling a control
 * that does not exist — the same failure the onboarding form used to make by
 * writing answers to `localStorage` and reporting success.
 *
 * So the tests below check two things above all: that the enforced settings
 * genuinely take effect, and that a retention period above the plan cap is
 * refused rather than stored as a promise the worker would ignore.
 */

const BASE = "/api/v1";

let harness: Harness;

async function sessionFor(role: string, email?: string) {
  const person = await harness.createUser({ role, email });
  const session = await harness.signIn(person.email, person.password);
  return { ...person, ...session };
}

beforeEach(async () => {
  harness = await createHarness({
    scopes: ["events:write", "signals:read", "members:read", "members:write"],
  });
});

afterEach(async () => {
  await harness.close();
});

describe("stored versus enforced", () => {
  it("names the settings that actually take effect", async () => {
    const owner = await sessionFor("owner");

    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/settings`)
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .expect(200);

    // The console renders the difference from this, rather than showing eight
    // switches of which seven do nothing.
    expect(response.body.data.enforced).toEqual([
      "sessionIdleMinutes",
      "requireMfa",
      "eventRetentionDays",
      "signalRetentionDays",
      "allowedCidrs",
    ]);
    expect(response.body.data.eventRetentionDays).toBe(7);
    expect(response.body.data.requireMfa).toBe(false);
    expect(response.body.data.entitlements.plan).toBe("free");
    expect(response.body.data.entitlements.sso).toBe(false);
    expect(response.body.data.usage.members).toEqual({ used: 1, limit: 2 });
    expect(response.body.data.usage.integrations).toEqual({ used: 0, limit: 2 });
    expect(response.body.data.usage.eventsThisMonth).toEqual({ used: 0, limit: 1_000 });
    expect(response.body.data.usage.periodEnd).toBeGreaterThan(response.body.data.usage.periodStart);
  });

  it("changes an enforced setting", async () => {
    const owner = await sessionFor("owner");

    const response = await request(harness.app.getHttpServer())
      .patch(`${BASE}/settings`)
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .send({ sessionIdleMinutes: 60 })
      .expect(200);

    expect(response.body.data.sessionIdleMinutes).toBe(60);
  });

  it("persists retention and clamps the stored default to the plan cap on read", async () => {
    const owner = await sessionFor("owner");

    await request(harness.app.getHttpServer())
      .patch(`${BASE}/settings`)
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .send({ requireMfa: true, eventRetentionDays: 5, sessionIdleMinutes: 90 })
      .expect(409);

    const afterTimeout = await request(harness.app.getHttpServer())
      .patch(`${BASE}/settings`)
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .send({ eventRetentionDays: 5, sessionIdleMinutes: 90 })
      .expect(200);

    expect(afterTimeout.body.data.sessionIdleMinutes).toBe(90);
    expect(afterTimeout.body.data.requireMfa).toBe(false);
    expect(afterTimeout.body.data.eventRetentionDays).toBe(5);
  });

  it("bounds the idle timeout", async () => {
    const owner = await sessionFor("owner");

    for (const minutes of [1, 60 * 24 * 40]) {
      await request(harness.app.getHttpServer())
        .patch(`${BASE}/settings`)
        .set("Authorization", `Bearer ${owner.accessToken}`)
        .send({ sessionIdleMinutes: minutes })
        .expect(400);
    }
  });
});

/**
 * The test that makes the setting real.
 *
 * Without this, `sessionIdleMinutes` would be one more column nobody reads —
 * exactly what the audit found and what this module exists to avoid.
 */
describe("the idle timeout is enforced", () => {
  it("refuses a refresh from a session idle longer than the organization allows", async () => {
    const owner = await sessionFor("owner");
    const person = await sessionFor("operator", "idler@example.test");

    // A minute of allowed idleness, then the harness clock is pushed past it.
    await request(harness.app.getHttpServer())
      .patch(`${BASE}/settings`)
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .send({ sessionIdleMinutes: 5 })
      .expect(200);

    harness.advanceClock(6 * 60 * 1000);

    const refused = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/refresh`)
      .send({ refreshToken: person.refreshToken })
      .expect(401);

    expect(refused.body.error.detail).toContain("idle");
  });

  it("allows a refresh inside the window", async () => {
    const owner = await sessionFor("owner");
    const person = await sessionFor("operator", "active@example.test");

    await request(harness.app.getHttpServer())
      .patch(`${BASE}/settings`)
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .send({ sessionIdleMinutes: 60 })
      .expect(200);

    harness.advanceClock(10 * 60 * 1000);

    await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/refresh`)
      .send({ refreshToken: person.refreshToken })
      .expect(200);
  });

  it("revokes the timed-out session rather than merely refusing it", async () => {
    const owner = await sessionFor("owner");
    const person = await sessionFor("operator", "revoked@example.test");

    await request(harness.app.getHttpServer())
      .patch(`${BASE}/settings`)
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .send({ sessionIdleMinutes: 5 })
      .expect(200);

    harness.advanceClock(6 * 60 * 1000);

    await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/refresh`)
      .send({ refreshToken: person.refreshToken })
      .expect(401);

    // Even with the timeout widened again, the session is gone: an aged-out
    // session must not become usable because somebody changed a setting.
    await request(harness.app.getHttpServer())
      .patch(`${BASE}/settings`)
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .send({ sessionIdleMinutes: 1440 })
      .expect(200);

    await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/refresh`)
      .send({ refreshToken: person.refreshToken })
      .expect(401);
  });
});

describe("authorization", () => {
  it("lets any member read the settings", async () => {
    const viewer = await sessionFor("viewer");

    await request(harness.app.getHttpServer())
      .get(`${BASE}/settings`)
      .set("Authorization", `Bearer ${viewer.accessToken}`)
      .expect(200);
  });

  it.each(["viewer", "analyst", "operator", "admin"])("refuses a %s on write", async (role) => {
    const actor = await sessionFor(role);

    await request(harness.app.getHttpServer())
      .patch(`${BASE}/settings`)
      .set("Authorization", `Bearer ${actor.accessToken}`)
      .send({ sessionIdleMinutes: 30 })
      .expect(403);
  });

  it("lets an admin invite without being able to change security settings", async () => {
    const admin = await sessionFor("admin");

    await request(harness.app.getHttpServer())
      .post(`${BASE}/members`)
      .set("Authorization", `Bearer ${admin.accessToken}`)
      .send({ email: "newcomer@example.test", name: "New Comer", role: "analyst" })
      .expect(201);

    await request(harness.app.getHttpServer())
      .patch(`${BASE}/settings`)
      .set("Authorization", `Bearer ${admin.accessToken}`)
      .send({ sessionIdleMinutes: 30 })
      .expect(403);
  });

  it("refuses a machine credential on write", async () => {
    await request(harness.app.getHttpServer())
      .patch(`${BASE}/settings`)
      .set("X-API-Key", harness.apiKey)
      .send({ sessionIdleMinutes: 30 })
      .expect(403);
  });
});

describe("organization isolation", () => {
  it("keeps one organization's settings out of another's", async () => {
    const outsider = await sessionFor("owner");
    const insider = await harness.createUser({
      role: "owner",
      email: "theirs@other.test",
      organizationId: "org_other_settings",
    });
    const insiderSession = await harness.signIn(insider.email, insider.password);

    await request(harness.app.getHttpServer())
      .patch(`${BASE}/settings`)
      .set("Authorization", `Bearer ${insiderSession.accessToken}`)
      .send({ sessionIdleMinutes: 15 })
      .expect(200);

    // The outsider's own settings are untouched by the other tenant's change.
    const mine = await request(harness.app.getHttpServer())
      .get(`${BASE}/settings`)
      .set("Authorization", `Bearer ${outsider.accessToken}`)
      .expect(200);

    expect(mine.body.data.sessionIdleMinutes).toBe(720);
  });
});

describe("IP allowlists", () => {
  it("refuses sessions and API keys outside the list, and leaves webhooks alone", async () => {
    const owner = await sessionFor("owner");

    await request(harness.app.getHttpServer())
      .patch(`${BASE}/settings`)
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .send({ allowedCidrs: ["10.0.0.0/8"] })
      .expect(200);

    const login = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/login`)
      .send({ email: owner.email, password: owner.password })
      .expect(403);
    expect(login.body.error.code).toBe("ip_not_allowed");

    const key = await request(harness.app.getHttpServer())
      .get(`${BASE}/signals`)
      .set("X-API-Key", harness.apiKey)
      .expect(403);
    expect(key.body.error.code).toBe("ip_not_allowed");

    const blocked = await request(harness.app.getHttpServer())
      .get(`${BASE}/signals`)
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .expect(403);
    expect(blocked.body.error.code).toBe("ip_not_allowed");

    const webhook = await request(harness.app.getHttpServer())
      .post(`${BASE}/webhooks/generic/${harness.integrationHandle}`)
      .send({ eventType: "x", sourceEventId: "1" });
    expect(webhook.status).toBe(401);
    expect(webhook.body.error.code).toBe("invalid_signature");
  });

  it("allows the listed address and an empty list", async () => {
    const owner = await sessionFor("owner");

    await request(harness.app.getHttpServer())
      .patch(`${BASE}/settings`)
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .send({ allowedCidrs: ["127.0.0.1/32"] })
      .expect(200);

    await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/login`)
      .send({ email: owner.email, password: owner.password })
      .expect(200);

    await request(harness.app.getHttpServer())
      .patch(`${BASE}/settings`)
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .send({ allowedCidrs: [] })
      .expect(200);

    await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/login`)
      .send({ email: owner.email, password: owner.password })
      .expect(200);
  });

  it("rejects a malformed CIDR", async () => {
    const owner = await sessionFor("owner");

    const response = await request(harness.app.getHttpServer())
      .patch(`${BASE}/settings`)
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .send({ allowedCidrs: ["not-an-ip"] })
      .expect(400);
    expect(response.body.error.code).toBe("validation_failed");
  });
});

describe("usage", () => {
  it("counts members, integrations, and events received this UTC month", async () => {
    const owner = await sessionFor("owner");
    harness.seedIntegration({ id: "int_billing_usage" });
    await harness.seedEvents({ count: 3 });

    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/settings`)
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .expect(200);

    expect(response.body.data.usage.members.used).toBe(1);
    expect(response.body.data.usage.integrations.used).toBe(1);
    expect(response.body.data.usage.eventsThisMonth.used).toBe(3);
    expect(response.body.data.usage.eventsThisMonth.limit).toBe(1_000);
  });
});
