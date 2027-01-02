import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createHarness, type Harness } from "./harness";
import { tokenFromEmail } from "./mail";

/**
 * Managing members, end to end.
 *
 * Two classes of test dominate. The first is about not producing a state nobody
 * can recover from: an organization left without an owner is unmanageable, and
 * no support call can fix that from outside. The second is about an invitation
 * never becoming a credential somebody else chose.
 */

const BASE = "/api/v1";

let harness: Harness;

async function sessionFor(
  role: string,
  email?: string,
): Promise<{ token: string; userId: string; email: string; password: string }> {
  const person = await harness.createUser({ role, email });
  const session = await harness.signIn(person.email, person.password);
  return { token: session.accessToken, ...person };
}

beforeEach(async () => {
  harness = await createHarness({
    scopes: ["events:write", "signals:read", "members:read", "members:write"],
  });
});

afterEach(async () => {
  await harness.close();
});

describe("inviting", () => {
  it("creates an account that cannot be signed into until a password is set", async () => {
    const owner = await sessionFor("owner");

    const invited = await request(harness.app.getHttpServer())
      .post(`${BASE}/members`)
      .set("Authorization", `Bearer ${owner.token}`)
      .send({ email: "newcomer@example.test", name: "New Comer", role: "analyst" })
      .expect(201);

    expect(invited.body.data.status).toBe("invited");
    expect(invited.body.data.role).toBe("analyst");
    // Never joined, so not the epoch.
    expect(invited.body.data.joinedAt).toBeNull();

    // The account exists but holds no password, so no sign-in can succeed
    // against it — an invitation must not hand somebody a credential a
    // colleague chose.
    await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/login`)
      .send({ email: "newcomer@example.test", password: "" })
      .expect(400);

    // The invitation mail sets the first password and activates the account.
    const mail = harness.lastOutboundEmail();
    expect(mail?.to).toBe("newcomer@example.test");
    await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/reset-password`)
      .send({ token: tokenFromEmail(mail), password: "a-newcomer-password" })
      .expect(200);
    await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/login`)
      .send({ email: "newcomer@example.test", password: "a-newcomer-password" })
      .expect(200);

    await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/login`)
      .send({ email: "newcomer@example.test", password: "anything-at-all-here" })
      .expect(401);
  });

  it("never returns a password hash with the new member", async () => {
    const owner = await sessionFor("owner");

    const invited = await request(harness.app.getHttpServer())
      .post(`${BASE}/members`)
      .set("Authorization", `Bearer ${owner.token}`)
      .send({ email: "nohash@example.test", name: "No Hash", role: "viewer" })
      .expect(201);

    expect(JSON.stringify(invited.body)).not.toContain("passwordHash");
  });

  it("refuses to re-invite somebody who is already a member", async () => {
    const owner = await sessionFor("owner");
    const existing = await sessionFor("viewer", "already@example.test");

    // Silently accepting this would be a role change disguised as an
    // invitation.
    const response = await request(harness.app.getHttpServer())
      .post(`${BASE}/members`)
      .set("Authorization", `Bearer ${owner.token}`)
      .send({ email: existing.email, name: "Already", role: "owner" })
      .expect(409);

    expect(response.body.error.code).toBe("invalid_state");
  });

  it("rejects a role that is not in the authorization table", async () => {
    const owner = await sessionFor("owner");

    await request(harness.app.getHttpServer())
      .post(`${BASE}/members`)
      .set("Authorization", `Bearer ${owner.token}`)
      .send({ email: "typo@example.test", name: "Typo", role: "superadmin" })
      .expect(400);
  });

  it("appears in the member list afterwards", async () => {
    const owner = await sessionFor("owner");

    await request(harness.app.getHttpServer())
      .post(`${BASE}/members`)
      .set("Authorization", `Bearer ${owner.token}`)
      .send({ email: "listed@example.test", name: "Listed", role: "operator" })
      .expect(201);

    const members = await request(harness.app.getHttpServer())
      .get(`${BASE}/members`)
      .set("Authorization", `Bearer ${owner.token}`)
      .expect(200);

    expect(members.body.data.map((m: { email: string }) => m.email)).toContain("listed@example.test");
  });
});

describe("changing roles", () => {
  it("changes somebody else's role", async () => {
    const owner = await sessionFor("owner");
    const other = await sessionFor("viewer", "promote-me@example.test");

    const response = await request(harness.app.getHttpServer())
      .patch(`${BASE}/members/${other.userId}`)
      .set("Authorization", `Bearer ${owner.token}`)
      .send({ role: "admin" })
      .expect(200);

    expect(response.body.data.role).toBe("admin");
  });

  it("refuses to change your own role", async () => {
    const owner = await sessionFor("owner");

    // An owner who demotes themselves by accident has no way back: the
    // permission needed to undo it is the one they just gave up.
    const response = await request(harness.app.getHttpServer())
      .patch(`${BASE}/members/${owner.userId}`)
      .set("Authorization", `Bearer ${owner.token}`)
      .send({ role: "viewer" })
      .expect(409);

    expect(response.body.error.code).toBe("invalid_state");
  });

  it("refuses to demote the only owner", async () => {
    const owner = await sessionFor("owner");
    const admin = await sessionFor("admin", "the-admin@example.test");

    // The admin may manage members, but not into a state where nobody owns the
    // organization.
    const response = await request(harness.app.getHttpServer())
      .patch(`${BASE}/members/${owner.userId}`)
      .set("Authorization", `Bearer ${admin.token}`)
      .send({ role: "viewer" })
      .expect(409);

    expect(response.body.error.detail).toContain("owner");
  });

  it("allows demoting an owner once there is a second one", async () => {
    const first = await sessionFor("owner");
    const second = await sessionFor("owner", "second-owner@example.test");

    await request(harness.app.getHttpServer())
      .patch(`${BASE}/members/${second.userId}`)
      .set("Authorization", `Bearer ${first.token}`)
      .send({ role: "admin" })
      .expect(200);
  });

  it("404s for somebody who is not a member here", async () => {
    const owner = await sessionFor("owner");

    await request(harness.app.getHttpServer())
      .patch(`${BASE}/members/usr_does_not_exist`)
      .set("Authorization", `Bearer ${owner.token}`)
      .send({ role: "viewer" })
      .expect(404);
  });
});

describe("revoking access", () => {
  it("removes the member and cuts their sessions immediately", async () => {
    const owner = await sessionFor("owner");
    const doomed = await sessionFor("operator", "leaving@example.test");

    // Live before.
    await request(harness.app.getHttpServer())
      .get(`${BASE}/auth/me`)
      .set("Authorization", `Bearer ${doomed.token}`)
      .expect(200);

    await request(harness.app.getHttpServer())
      .delete(`${BASE}/members/${doomed.userId}`)
      .set("Authorization", `Bearer ${owner.token}`)
      .expect(204);

    // Their session is dead now, not when the access token happens to expire —
    // otherwise a removed member keeps the tenant for another fifteen minutes.
    await request(harness.app.getHttpServer())
      .get(`${BASE}/auth/me`)
      .set("Authorization", `Bearer ${doomed.token}`)
      .expect(401);
  });

  it("drops them from the member list", async () => {
    const owner = await sessionFor("owner");
    const doomed = await sessionFor("viewer", "gone@example.test");

    await request(harness.app.getHttpServer())
      .delete(`${BASE}/members/${doomed.userId}`)
      .set("Authorization", `Bearer ${owner.token}`)
      .expect(204);

    const members = await request(harness.app.getHttpServer())
      .get(`${BASE}/members`)
      .set("Authorization", `Bearer ${owner.token}`)
      .expect(200);

    expect(members.body.data.map((m: { email: string }) => m.email)).not.toContain("gone@example.test");
  });

  it("refuses to remove yourself", async () => {
    const owner = await sessionFor("owner");

    await request(harness.app.getHttpServer())
      .delete(`${BASE}/members/${owner.userId}`)
      .set("Authorization", `Bearer ${owner.token}`)
      .expect(409);
  });

  it("refuses to remove the only owner", async () => {
    const owner = await sessionFor("owner");
    const admin = await sessionFor("admin", "admin2@example.test");

    await request(harness.app.getHttpServer())
      .delete(`${BASE}/members/${owner.userId}`)
      .set("Authorization", `Bearer ${admin.token}`)
      .expect(409);
  });

  it("lets a revoked person be invited back", async () => {
    const owner = await sessionFor("owner");
    const person = await sessionFor("viewer", "boomerang@example.test");

    await request(harness.app.getHttpServer())
      .delete(`${BASE}/members/${person.userId}`)
      .set("Authorization", `Bearer ${owner.token}`)
      .expect(204);

    const reinvited = await request(harness.app.getHttpServer())
      .post(`${BASE}/members`)
      .set("Authorization", `Bearer ${owner.token}`)
      .send({ email: person.email, name: "Boomerang", role: "operator" })
      .expect(201);

    expect(reinvited.body.data.role).toBe("operator");
  });
});

describe("authorization", () => {
  it.each(["viewer", "analyst", "operator"])("refuses a %s", async (role) => {
    const actor = await sessionFor(role);
    const target = await sessionFor("viewer", `target-${role}@example.test`);

    await request(harness.app.getHttpServer())
      .post(`${BASE}/members`)
      .set("Authorization", `Bearer ${actor.token}`)
      .send({ email: `new-${role}@example.test`, name: "New", role: "viewer" })
      .expect(403);

    await request(harness.app.getHttpServer())
      .patch(`${BASE}/members/${target.userId}`)
      .set("Authorization", `Bearer ${actor.token}`)
      .send({ role: "admin" })
      .expect(403);

    await request(harness.app.getHttpServer())
      .delete(`${BASE}/members/${target.userId}`)
      .set("Authorization", `Bearer ${actor.token}`)
      .expect(403);
  });

  it("refuses a machine credential on every mutation", async () => {
    const target = await sessionFor("viewer", "key-target@example.test");

    // Membership is about people. A key in a CI job must not be able to grant
    // itself colleagues or remove them.
    await request(harness.app.getHttpServer())
      .post(`${BASE}/members`)
      .set("X-API-Key", harness.apiKey)
      .send({ email: "via-key@example.test", name: "Via Key", role: "owner" })
      .expect(403);

    await request(harness.app.getHttpServer())
      .delete(`${BASE}/members/${target.userId}`)
      .set("X-API-Key", harness.apiKey)
      .expect(403);
  });

  it("leaves the member untouched when a mutation is refused", async () => {
    const viewer = await sessionFor("viewer");
    const target = await sessionFor("operator", "untouched@example.test");

    await request(harness.app.getHttpServer())
      .patch(`${BASE}/members/${target.userId}`)
      .set("Authorization", `Bearer ${viewer.token}`)
      .send({ role: "owner" })
      .expect(403);

    const owner = await sessionFor("owner");
    const members = await request(harness.app.getHttpServer())
      .get(`${BASE}/members`)
      .set("Authorization", `Bearer ${owner.token}`)
      .expect(200);

    const untouched = members.body.data.find((m: { email: string }) => m.email === target.email);
    expect(untouched.role).toBe("operator");
  });
});

describe("organization isolation", () => {
  const OTHER_ORG = "org_other_team";

  it("refuses to touch a member of another organization", async () => {
    const outsider = await sessionFor("owner");
    const foreign = await harness.createUser({
      role: "operator",
      email: "theirs@other.test",
      organizationId: OTHER_ORG,
    });

    // The same answer an id that exists nowhere gets: confirming this one is
    // real would disclose the other tenant's membership.
    await request(harness.app.getHttpServer())
      .patch(`${BASE}/members/${foreign.userId}`)
      .set("Authorization", `Bearer ${outsider.token}`)
      .send({ role: "viewer" })
      .expect(404);

    await request(harness.app.getHttpServer())
      .delete(`${BASE}/members/${foreign.userId}`)
      .set("Authorization", `Bearer ${outsider.token}`)
      .expect(404);
  });

  it("leaves the foreign member's access intact after a refused removal", async () => {
    const outsider = await sessionFor("owner");
    const foreign = await harness.createUser({
      role: "operator",
      email: "still-here@other.test",
      organizationId: OTHER_ORG,
    });
    const foreignSession = await harness.signIn(foreign.email, foreign.password);

    await request(harness.app.getHttpServer())
      .delete(`${BASE}/members/${foreign.userId}`)
      .set("Authorization", `Bearer ${outsider.token}`)
      .expect(404);

    await request(harness.app.getHttpServer())
      .get(`${BASE}/auth/me`)
      .set("Authorization", `Bearer ${foreignSession.accessToken}`)
      .expect(200);
  });
});
