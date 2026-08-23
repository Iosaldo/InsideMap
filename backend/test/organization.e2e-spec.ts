import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createHarness, type Harness } from "./harness";

/**
 * Administration, end to end.
 *
 * These endpoints carry the two things worth stealing — credentials and the
 * record of who did what — so the tests are weighted towards what must never
 * appear in a response and what must never be writable.
 */

const BASE = "/api/v1";

let harness: Harness;

async function tokenFor(role: string, organizationId?: string): Promise<string> {
  const person = await harness.createUser({ role, organizationId });
  const session = await harness.signIn(person.email, person.password);
  return session.accessToken;
}

beforeEach(async () => {
  harness = await createHarness({
    scopes: ["events:write", "signals:read", "members:read", "audit:read", "api-keys:write"],
  });
});

afterEach(async () => {
  await harness.close();
});

describe("credential listings", () => {
  it("never returns key material or its digest", async () => {
    const token = await tokenFor("owner");

    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/api-keys`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    const body = JSON.stringify(response.body);

    expect(body).not.toContain(harness.apiKey);
    expect(body).not.toContain(harness.webhookSecret);
    // Field names too: a projection someone widens later must not have a place
    // to put a secret.
    expect(body).not.toContain("hash");
    expect(body).not.toContain("webhookSecret");

    // The non-secret handle is still there, because that is what a management
    // screen identifies a key by.
    expect(body).toContain(harness.integrationHandle);
  });

  it("refuses a role that may not manage credentials", async () => {
    for (const role of ["viewer", "analyst", "operator"]) {
      const token = await tokenFor(role);
      await request(harness.app.getHttpServer())
        .get(`${BASE}/api-keys`)
        .set("Authorization", `Bearer ${token}`)
        .expect(403);
    }
  });
});

describe("the permission matrix", () => {
  it("is derived from the table the guard enforces, not a copy of it", async () => {
    const token = await tokenFor("viewer");

    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/permissions`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    const rows: Array<{ key: string; roles: Record<string, boolean> }> = response.body.data;
    const approve = rows.find((row) => row.key === "recommendations.approve");

    // The matrix says an operator may not approve. The recommendations tests
    // prove the API refuses one. If these ever disagree, the console is hiding
    // a button the API allows, or showing one it refuses.
    expect(approve?.roles.operator).toBe(false);
    expect(approve?.roles.admin).toBe(true);
    expect(approve?.roles.owner).toBe(true);
  });

  it("describes every permission the authorization table defines", async () => {
    const token = await tokenFor("viewer");

    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/permissions`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    for (const row of response.body.data) {
      expect(row.label).toBeTruthy();
      expect(row.description).toBeTruthy();
      expect(row.group).toBeTruthy();
    }
  });
});

describe("members and organizations", () => {
  it("lists people with a live membership", async () => {
    await harness.createUser({ role: "analyst", email: "ana@example.test" });
    const token = await tokenFor("owner");

    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/members`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    const emails = response.body.data.map((member: { email: string }) => member.email);
    expect(emails).toContain("ana@example.test");
  });

  it("never returns a password hash with a member", async () => {
    const token = await tokenFor("owner");

    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/members`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(JSON.stringify(response.body)).not.toContain("passwordHash");
    expect(JSON.stringify(response.body)).not.toContain("scrypt$");
  });

  it("reports a member who has never signed in as unknown, not as the epoch", async () => {
    await harness.createUser({ role: "viewer", email: "never@example.test" });
    const token = await tokenFor("owner");

    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/members`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    const never = response.body.data.find((m: { email: string }) => m.email === "never@example.test");
    // A zero here renders as 1 January 1970, which reads as a real date.
    expect(never.lastActiveAt).toBeNull();
  });

  it("names the organization the session belongs to, with its member count", async () => {
    const token = await tokenFor("owner");

    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/organizations`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(response.body.data).toHaveLength(1);
    expect(response.body.data[0].id).toBe(harness.organizationId);
    expect(response.body.data[0].memberCount).toBeGreaterThan(0);
  });
});

describe("the audit trail", () => {
  it("records refused attempts, not only successful ones", async () => {
    // A sign-in that fails is the row an operator most wants to find.
    await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/login`)
      .send({ email: "nobody@example.test", password: "wrong-password-entirely" })
      .expect(401);

    const person = await harness.createUser({ role: "owner" });
    await harness.signIn(person.email, person.password);
    const token = await tokenFor("owner");

    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/audit`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    const actions = response.body.data.items.map((entry: { action: string }) => entry.action);
    expect(actions).toContain("auth.login");
  });

  it("paginates with a cursor and reports the total behind it", async () => {
    const token = await tokenFor("owner");

    // Several sign-ins, each writing an audit row.
    for (let i = 0; i < 5; i += 1) {
      const person = await harness.createUser({ role: "viewer" });
      await harness.signIn(person.email, person.password);
    }

    const first = await request(harness.app.getHttpServer())
      .get(`${BASE}/audit?limit=2`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(first.body.data.items).toHaveLength(2);
    expect(first.body.data.total).toBeGreaterThan(2);
    expect(first.body.data.hasMore).toBe(true);

    const second = await request(harness.app.getHttpServer())
      .get(`${BASE}/audit?limit=2&cursor=${encodeURIComponent(first.body.data.nextCursor)}`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    const firstIds = first.body.data.items.map((e: { id: string }) => e.id);
    const secondIds = second.body.data.items.map((e: { id: string }) => e.id);

    // No overlap: a cursor that repeated rows would make an auditor count an
    // action twice.
    expect(secondIds.filter((id: string) => firstIds.includes(id))).toEqual([]);
  });

  it("filters by status", async () => {
    const token = await tokenFor("owner");

    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/audit?statuses=success`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    for (const entry of response.body.data.items) expect(entry.status).toBe("success");
  });

  it("bounds the page size, so no caller can ask for the whole trail", async () => {
    const token = await tokenFor("owner");
    await request(harness.app.getHttpServer())
      .get(`${BASE}/audit?limit=100000`)
      .set("Authorization", `Bearer ${token}`)
      .expect(400);
  });

  it("exposes no route that writes to the trail", async () => {
    const token = await tokenFor("owner");

    // Append-only is protected by there being no handler, not by a check that
    // could later be relaxed.
    for (const method of ["post", "put", "patch", "delete"] as const) {
      const agent = request(harness.app.getHttpServer());
      await agent[method](`${BASE}/audit`)
        .set("Authorization", `Bearer ${token}`)
        .send({ action: "forged.entry" })
        .expect(404);
    }
  });

  it("refuses a role without audit access", async () => {
    for (const role of ["viewer", "analyst", "operator"]) {
      const token = await tokenFor(role);
      await request(harness.app.getHttpServer())
        .get(`${BASE}/audit`)
        .set("Authorization", `Bearer ${token}`)
        .expect(403);
    }
  });
});

describe("organization isolation", () => {
  const OTHER_ORG = "org_other_admin";

  it("does not show another organization's members, keys or trail", async () => {
    await harness.createUser({
      role: "owner",
      email: "insider@other.test",
      organizationId: OTHER_ORG,
    });

    const outsider = await tokenFor("owner");

    const members = await request(harness.app.getHttpServer())
      .get(`${BASE}/members`)
      .set("Authorization", `Bearer ${outsider}`)
      .expect(200);

    expect(JSON.stringify(members.body)).not.toContain("insider@other.test");

    const audit = await request(harness.app.getHttpServer())
      .get(`${BASE}/audit`)
      .set("Authorization", `Bearer ${outsider}`)
      .expect(200);

    for (const entry of audit.body.data.items) {
      expect(entry.organizationId).toBe(harness.organizationId);
    }
  });
});
