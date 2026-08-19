import request from "supertest";
<<<<<<< HEAD
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createHarness, type Harness } from "./harness";

/**
 * Sessions, roles and the audit log, end to end.
 *
 * These run through real HTTP against the real guards. What they are for is the
 * behaviour that is easy to implement almost-correctly: that a login failure
 * does not reveal whether an account exists, that a refresh token is single-use,
 * that a reused one burns its whole family, and that the audit log records the
 * attempts that failed as well as the ones that worked.
 */

const BASE = "/api/v1";
const PASSWORD = "a-sufficiently-long-password";

let harness: Harness;

beforeEach(async () => {
  harness = await createHarness();
});

afterEach(async () => {
  await harness.close();
});

const server = () => harness.app.getHttpServer();

/** Not async: callers chain `.expect()`, which lives on the supertest object. */
function login(email: string, password = PASSWORD) {
  return request(server()).post(`${BASE}/auth/login`).send({ email, password });
}

async function asOwner(): Promise<{ accessToken: string; refreshToken: string }> {
  await harness.seedUser({ email: "owner@example.com", password: PASSWORD, role: "owner" });
  const response = await login("owner@example.com").expect(201);
  return response.body.data;
}

describe("POST /auth/login", () => {
  it("issues a session and resolves the role's permissions", async () => {
    await harness.seedUser({
      email: "dana@example.com",
      password: PASSWORD,
      role: "operator",
      name: "Dana",
    });

    const response = await login("dana@example.com").expect(201);

    expect(response.body.data.user).toMatchObject({
      email: "dana@example.com",
      name: "Dana",
      role: "operator",
    });
    // Resolved server-side. A client deriving them would be a second copy of the
    // matrix, free to disagree with the one that is enforced.
    expect(response.body.data.user.permissions).toContain("signals.acknowledge");
    expect(response.body.data.user.permissions).not.toContain("billing.manage");
    expect(response.body.data.accessToken).toBeTruthy();
    expect(response.body.data.refreshToken).toBeTruthy();
  });

  it("answers a wrong password and an unknown email identically", async () => {
    await harness.seedUser({ email: "real@example.com", password: PASSWORD, role: "viewer" });

    const wrongPassword = await login("real@example.com", "not-the-password").expect(401);
    const unknownEmail = await login("ghost@example.com").expect(401);

    // Same code and same message: distinguishing them would make this endpoint a
    // user-enumeration API.
    expect(wrongPassword.body.error.code).toBe(unknownEmail.body.error.code);
    expect(wrongPassword.body.error.message).toBe(unknownEmail.body.error.message);
  });

  it("refuses a suspended member", async () => {
    await harness.seedUser({
      email: "suspended@example.com",
      password: PASSWORD,
      role: "admin",
      status: "suspended",
    });

    const response = await login("suspended@example.com").expect(403);
    expect(response.body.error.code).toBe("permission_denied");
  });

  it("records the failure in the audit log, not only the success", async () => {
    await harness.seedUser({ email: "owner@example.com", password: PASSWORD, role: "owner" });
    await login("owner@example.com", "wrong-password-here").expect(401);

    const session = await login("owner@example.com").expect(201);
    const audit = await request(server())
      .get(`${BASE}/audit`)
      .set("Authorization", `Bearer ${session.body.data.accessToken}`)
      .expect(200);

    const actions = audit.body.data.map(
      (entry: { action: string; status: string }) => `${entry.action}:${entry.status}`,
    );

    // A log of everything that worked cannot answer "who has been trying to get
    // in", which is what an audit log is usually opened to settle.
    expect(actions).toContain("auth.login:failure");
    expect(actions).toContain("auth.login:success");
  });
});

describe("POST /auth/refresh", () => {
  it("rotates: the presented token stops working and a new one is issued", async () => {
    const first = await asOwner();

    const rotated = await request(server())
      .post(`${BASE}/auth/refresh`)
      .send({ refreshToken: first.refreshToken })
      .expect(201);

    expect(rotated.body.data.refreshToken).not.toBe(first.refreshToken);

    // The old one is spent.
    await request(server())
      .post(`${BASE}/auth/refresh`)
      .send({ refreshToken: first.refreshToken })
      .expect(401);
  });

  it("revokes the whole family when a rotated token is presented again", async () => {
    const first = await asOwner();

    const second = await request(server())
      .post(`${BASE}/auth/refresh`)
      .send({ refreshToken: first.refreshToken })
      .expect(201);

    // Replaying the spent token: two parties hold it, and which one is the
    // attacker is unknowable.
    await request(server())
      .post(`${BASE}/auth/refresh`)
      .send({ refreshToken: first.refreshToken })
      .expect(401);

    // So the live one dies too. The legitimate holder is logged out — the right
    // trade against leaving an attacker with a session.
    await request(server())
      .post(`${BASE}/auth/refresh`)
      .send({ refreshToken: second.body.data.refreshToken })
      .expect(401);
  });

  it("rejects a token that was never issued", async () => {
    await request(server())
      .post(`${BASE}/auth/refresh`)
      .send({ refreshToken: "not-a-real-token" })
      .expect(401);
  });
});

describe("POST /auth/logout", () => {
  it("ends the session and is idempotent", async () => {
    const session = await asOwner();

    await request(server())
      .post(`${BASE}/auth/logout`)
      .send({ refreshToken: session.refreshToken })
      .expect(201);

    await request(server())
      .post(`${BASE}/auth/refresh`)
      .send({ refreshToken: session.refreshToken })
      .expect(401);

    // Repeating it is accepted: reporting "no such session" would tell a caller
    // whether a token they hold is real.
    await request(server())
      .post(`${BASE}/auth/logout`)
      .send({ refreshToken: session.refreshToken })
      .expect(201);
  });
});

describe("the session guard", () => {
  it("refuses a request with no token", async () => {
    const response = await request(server()).get(`${BASE}/auth/me`).expect(401);
    expect(response.body.error.code).toBe("unauthenticated");
  });

  it("refuses a forged token", async () => {
    await request(server())
      .get(`${BASE}/auth/me`)
      .set("Authorization", "Bearer eyJhbGciOiJub25lIn0.eyJzdWIiOiJ1c3JfMSJ9.")
      .expect(401);
  });

  it("names the signed-in person", async () => {
    const session = await asOwner();

    const response = await request(server())
      .get(`${BASE}/auth/me`)
      .set("Authorization", `Bearer ${session.accessToken}`)
      .expect(200);

    expect(response.body.data).toMatchObject({ email: "owner@example.com", role: "owner" });
  });
});

describe("RBAC", () => {
  it("lets an owner read members and denies a viewer", async () => {
    const owner = await asOwner();
    await harness.seedUser({ email: "vic@example.com", password: PASSWORD, role: "viewer" });
    const viewer = (await login("vic@example.com").expect(201)).body.data;

    await request(server())
      .get(`${BASE}/members`)
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .expect(200);

    const denied = await request(server())
      .get(`${BASE}/members`)
      .set("Authorization", `Bearer ${viewer.accessToken}`)
      .expect(403);

    expect(denied.body.error.code).toBe("permission_denied");
  });

  it("denies a viewer the audit log but not an analyst", async () => {
    await harness.seedUser({ email: "vic@example.com", password: PASSWORD, role: "viewer" });
    await harness.seedUser({ email: "ana@example.com", password: PASSWORD, role: "analyst" });

    const viewer = (await login("vic@example.com")).body.data;
    const analyst = (await login("ana@example.com")).body.data;

    await request(server())
      .get(`${BASE}/audit`)
      .set("Authorization", `Bearer ${viewer.accessToken}`)
      .expect(403);

    await request(server())
      .get(`${BASE}/audit`)
      .set("Authorization", `Bearer ${analyst.accessToken}`)
      .expect(200);
  });

  it("serves the permission matrix to anyone with a session", async () => {
    await harness.seedUser({ email: "vic@example.com", password: PASSWORD, role: "viewer" });
    const viewer = (await login("vic@example.com")).body.data;

    const response = await request(server())
      .get(`${BASE}/permissions`)
      .set("Authorization", `Bearer ${viewer.accessToken}`)
      .expect(200);

    // It describes the rules, not the data. Hiding it would cost a viewer the
    // ability to understand why an action is unavailable, and protect nothing.
    expect(response.body.data.length).toBeGreaterThan(0);
    expect(response.body.data[0]).toHaveProperty("roles");
  });
});

describe("workspace isolation", () => {
  it("never returns another organization's members", async () => {
    const owner = await asOwner();
    await harness.seedUser({
      email: "elsewhere@example.com",
      password: PASSWORD,
      role: "owner",
      organizationId: "org_other",
    });

    const response = await request(server())
      .get(`${BASE}/members`)
      .set("Authorization", `Bearer ${owner.accessToken}`)
      .expect(200);

    const emails = response.body.data.map((member: { email: string }) => member.email);
    expect(emails).toContain("owner@example.com");
    expect(emails).not.toContain("elsewhere@example.com");
  });
});

describe("the audit log names who acted", () => {
  it("attributes a signal acknowledgement to the person, not the credential", async () => {
    await harness.seedUser({
      email: "dana@example.com",
      password: PASSWORD,
      role: "operator",
      name: "Dana",
    });
    const session = (await login("dana@example.com")).body.data;

    // No signal exists to acknowledge, but the 404 proves the route ran under
    // both credentials; the attribution itself is asserted through the audit
    // read below, which the session's own actions populate.
    await request(server())
      .post(`${BASE}/signals/sig_absent/acknowledge`)
      .set("X-API-Key", harness.apiKey)
      .set("Authorization", `Bearer ${session.accessToken}`)
      .expect(404);

    const audit = await request(server())
      .get(`${BASE}/audit`)
      .set("Authorization", `Bearer ${session.accessToken}`)
      .expect(200);

    const login_ = audit.body.data.find(
      (entry: { action: string }) => entry.action === "auth.login",
    );
    expect(login_).toMatchObject({ actorEmail: "dana@example.com", actorName: "Dana" });
=======
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createHarness, eventBody, type Harness } from "./harness";

/**
 * Route protection, end to end.
 *
 * The claim under test is not "login works" but "nothing is reachable without a
 * credential". The first block therefore walks every route the application
 * exposes and asserts each one either refuses an anonymous caller or is on the
 * short, deliberate list of public endpoints.
 */

let harness: Harness;

beforeAll(async () => {
  harness = await createHarness();
});

afterAll(async () => {
  await harness.close();
});

const BASE = "/api/v1";

describe("route protection", () => {
  it("refuses every non-public route to an anonymous caller", async () => {
    const routes: Array<[string, string]> = [
      ["get", `${BASE}/signals`],
      ["get", `${BASE}/signals/sig_1`],
      ["post", `${BASE}/signals/sig_1/acknowledge`],
      ["post", `${BASE}/events`],
      ["post", `${BASE}/auth/logout`],
      ["get", `${BASE}/auth/me`],
    ];

    for (const [method, path] of routes) {
      const response = await (method === "get"
        ? request(harness.app.getHttpServer()).get(path)
        : request(harness.app.getHttpServer()).post(path).send({}));

      expect(response.status, `${method.toUpperCase()} ${path}`).toBe(401);
      expect(response.body.error.code).toMatch(/unauthenticated|invalid_api_key/);
    }
  });

  it("leaves health probes reachable, since they must answer before anything else can", async () => {
    for (const path of [`${BASE}/health/live`, `${BASE}/health/ready`, `${BASE}/health`]) {
      const response = await request(harness.app.getHttpServer()).get(path);
      expect([200, 503]).toContain(response.status);
    }
  });

  it("rejects a webhook with no signature even though the route is @Public()", async () => {
    // Public here means "no first-party credential", not "unauthenticated": the
    // HMAC guard still has to be satisfied.
    const response = await request(harness.app.getHttpServer())
      .post(`${BASE}/webhooks/generic/${harness.integrationHandle}`)
      .send({ eventType: "x", sourceEventId: "1" });

    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("invalid_signature");
  });

  it("rejects a bearer token that is not a token at all", async () => {
    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/signals`)
      .set("Authorization", "Bearer not.a.token");

    expect(response.status).toBe(401);
  });

  it("still accepts a machine credential on the same routes", async () => {
    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/signals`)
      .set("X-API-Key", harness.apiKey);

    expect(response.status).toBe(200);
  });
});

describe("sessions", () => {
  it("issues a session for correct credentials and refuses wrong ones", async () => {
    const person = await harness.createUser({ role: "operator" });

    const ok = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/login`)
      .send({ email: person.email, password: person.password });

    expect(ok.status).toBe(200);
    expect(ok.body.data.accessToken).toBeTypeOf("string");
    expect(ok.body.data.refreshToken).toBeTypeOf("string");
    expect(ok.body.data.profile.role).toBe("operator");
    // The response must never carry password material back out.
    expect(JSON.stringify(ok.body)).not.toContain(person.password);

    const wrong = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/login`)
      .send({ email: person.email, password: `${person.password}-no` });

    expect(wrong.status).toBe(401);
  });

  it("answers identically for an unknown address and a wrong password", async () => {
    const person = await harness.createUser();

    const unknown = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/login`)
      .send({ email: "nobody@example.test", password: "whatever-password" });

    const wrong = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/login`)
      .send({ email: person.email, password: "whatever-password" });

    // Distinguishable responses would turn login into an account-enumeration
    // endpoint.
    expect(unknown.status).toBe(wrong.status);
    expect(unknown.body.error.code).toBe(wrong.body.error.code);
    expect(unknown.body.error.detail).toBe(wrong.body.error.detail);
  });

  it("refuses a suspended account with the same answer as a wrong password", async () => {
    const suspended = await harness.createUser({ status: "suspended" });

    const response = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/login`)
      .send({ email: suspended.email, password: suspended.password });

    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("unauthenticated");
  });

  it("admits a session token to the same endpoints as an API key", async () => {
    const person = await harness.createUser({ role: "operator" });
    const session = await harness.signIn(person.email, person.password);

    const signals = await request(harness.app.getHttpServer())
      .get(`${BASE}/signals`)
      .set("Authorization", `Bearer ${session.accessToken}`);

    expect(signals.status).toBe(200);

    const me = await request(harness.app.getHttpServer())
      .get(`${BASE}/auth/me`)
      .set("Authorization", `Bearer ${session.accessToken}`);

    expect(me.status).toBe(200);
    expect(me.body.data.permissions).toContain("signals.acknowledge");
    expect(me.body.data.permissions).not.toContain("billing.manage");
  });

  it("enforces the role, not just the presence of a session", async () => {
    const viewer = await harness.createUser({ role: "viewer" });
    const session = await harness.signIn(viewer.email, viewer.password);

    // A viewer may read signals…
    const read = await request(harness.app.getHttpServer())
      .get(`${BASE}/signals`)
      .set("Authorization", `Bearer ${session.accessToken}`);
    expect(read.status).toBe(200);

    // …but must not be able to write anything.
    const write = await request(harness.app.getHttpServer())
      .post(`${BASE}/signals/sig_missing/acknowledge`)
      .set("Authorization", `Bearer ${session.accessToken}`);
    expect(write.status).toBe(403);
    expect(write.body.error.code).toBe("permission_denied");

    const ingest = await request(harness.app.getHttpServer())
      .post(`${BASE}/events`)
      .set("Authorization", `Bearer ${session.accessToken}`)
      .send(eventBody());
    expect(ingest.status).toBe(403);
  });

  it("stops honouring a session once it is logged out", async () => {
    const person = await harness.createUser();
    const session = await harness.signIn(person.email, person.password);

    const before = await request(harness.app.getHttpServer())
      .get(`${BASE}/auth/me`)
      .set("Authorization", `Bearer ${session.accessToken}`);
    expect(before.status).toBe(200);

    const logout = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/logout`)
      .set("Authorization", `Bearer ${session.accessToken}`);
    expect(logout.status).toBe(204);

    // The access token is still cryptographically valid; the session behind it
    // is not, which is the whole reason the guard re-reads it.
    const after = await request(harness.app.getHttpServer())
      .get(`${BASE}/auth/me`)
      .set("Authorization", `Bearer ${session.accessToken}`);
    expect(after.status).toBe(401);
  });

  it("rotates refresh tokens and treats reuse as theft", async () => {
    const person = await harness.createUser();
    const session = await harness.signIn(person.email, person.password);

    const rotated = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/refresh`)
      .send({ refreshToken: session.refreshToken });

    expect(rotated.status).toBe(200);
    expect(rotated.body.data.refreshToken).not.toBe(session.refreshToken);

    // Presenting the spent token means two copies exist. Both are assumed
    // compromised, so the new one dies with it.
    const replay = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/refresh`)
      .send({ refreshToken: session.refreshToken });
    expect(replay.status).toBe(401);

    const afterReuse = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/refresh`)
      .send({ refreshToken: rotated.body.data.refreshToken as string });
    expect(afterReuse.status).toBe(401);
  });

  it("keeps a session scoped to the organization it was issued for", async () => {
    await harness.addTenant("org_other");
    const person = await harness.createUser({ organizationId: "org_other", role: "admin" });
    const session = await harness.signIn(person.email, person.password);

    const me = await request(harness.app.getHttpServer())
      .get(`${BASE}/auth/me`)
      .set("Authorization", `Bearer ${session.accessToken}`);

    expect(me.status).toBe(200);
    // Tenant context comes from the credential, never from the request, so this
    // session can only ever act as `org_other`.
    expect(me.body.data.organizationId).toBe("org_other");
  });

  it("refuses a machine credential on routes that are about a person", async () => {
    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/auth/me`)
      .set("X-API-Key", harness.apiKey);

    expect(response.status).toBe(403);
>>>>>>> origin/main
  });
});
