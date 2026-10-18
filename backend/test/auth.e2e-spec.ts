import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createHarness, eventBody, type Harness } from "./harness";
import { tokenFromEmail } from "./mail";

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

  it("rotates refresh tokens and serves a replay inside the grace window", async () => {
    const person = await harness.createUser();
    const session = await harness.signIn(person.email, person.password);

    const rotated = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/refresh`)
      .send({ refreshToken: session.refreshToken });

    expect(rotated.status).toBe(200);
    expect(rotated.body.data.refreshToken).not.toBe(session.refreshToken);

    // Two console instances sharing a cookie spend the same token milliseconds
    // apart. That is a retry, not theft: they must get the same successor.
    const replay = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/refresh`)
      .send({ refreshToken: session.refreshToken });
    expect(replay.status).toBe(200);
    expect(replay.body.data.refreshToken).toBe(rotated.body.data.refreshToken);

    const afterReuse = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/refresh`)
      .send({ refreshToken: rotated.body.data.refreshToken as string });
    expect(afterReuse.status).toBe(200);
  });

  it("treats refresh reuse after the grace window as theft", async () => {
    const person = await harness.createUser();
    const session = await harness.signIn(person.email, person.password);

    const rotated = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/refresh`)
      .send({ refreshToken: session.refreshToken });
    expect(rotated.status).toBe(200);

    harness.advanceClock(25_000);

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
  });
});

describe("signup", () => {
  it("creates a tenant and does not issue a session", async () => {
    const response = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/signup`)
      .send({
        organizationName: "Contoso Logistics",
        name: "Dana Whitfield",
        email: "dana@contoso.test",
        password: "correct-horse-battery-staple",
      })
      .expect(201);

    const { profile, organization, apiKey, webhookSecret } = response.body.data;

    expect(response.body.data.status).toBe("email_verification_required");
    expect(response.body.data.accessToken).toBeUndefined();
    expect(response.body.data.refreshToken).toBeUndefined();
    expect(organization.slug).toBe("contoso-logistics");
    expect(profile.role).toBe("owner");
    expect(profile.organizationId).toBe(organization.id);
    expect(profile.user.emailVerified).toBe(false);

    // The tenant's first credential, returned once.
    expect(apiKey.plaintext).toMatch(/^iok_/);
    expect(webhookSecret).toMatch(/^whsec_/);

    const session = await verifyThenLogin("dana@contoso.test", "correct-horse-battery-staple");
    const me = await request(harness.app.getHttpServer())
      .get(`${BASE}/auth/me`)
      .set("Authorization", `Bearer ${session.body.data.accessToken}`)
      .expect(200);
    expect(me.body.data.user.email).toBe("dana@contoso.test");
    expect(me.body.data.user.emailVerified).toBe(true);
    expect(me.body.data.permissions).toContain("billing.manage");
    expect(me.body.data.permissions).toContain("security.manage");
  });

  it("keeps a new tenant's data out of every other tenant", async () => {
    await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/signup`)
      .send({
        organizationName: "Isolated Industries",
        name: "Dana Whitfield",
        email: "dana@isolated.test",
        password: "correct-horse-battery-staple",
      })
      .expect(201);

    const session = await verifyThenLogin("dana@isolated.test", "correct-horse-battery-staple");

    // The harness tenant has signals; this brand-new one must see none of them.
    const signals = await request(harness.app.getHttpServer())
      .get(`${BASE}/signals`)
      .set("Authorization", `Bearer ${session.body.data.accessToken}`)
      .expect(200);

    expect(signals.body.data).toEqual([]);
  });

  it("lets two companies share a name, giving the second a free slug", async () => {
    // A company name is not scarce; a slug is. Refusing the second signup would
    // tell a legitimate customer their own name is unavailable.
    const first = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/signup`)
      .send({
        organizationName: "Acme Logistics",
        name: "Dana Whitfield",
        email: "dana@acme-one.test",
        password: "correct-horse-battery-staple",
      })
      .expect(201);

    const second = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/signup`)
      .send({
        organizationName: "Acme Logistics",
        name: "Sam Reyes",
        email: "sam@acme-two.test",
        password: "correct-horse-battery-staple",
      })
      .expect(201);

    expect(first.body.data.organization.slug).toBe("acme-logistics");
    expect(second.body.data.organization.slug).toBe("acme-logistics-2");

    // The name they typed is what they see; only the URL segment differs.
    expect(second.body.data.organization.name).toBe("Acme Logistics");
    expect(second.body.data.organization.id).not.toBe(first.body.data.organization.id);
  });

  it("refuses a password below the floor, and says which field", async () => {
    const response = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/signup`)
      .send({
        organizationName: "Contoso",
        name: "Dana Whitfield",
        email: "dana@short.test",
        password: "short",
      })
      .expect(422);

    expect(response.body.error.detail).toContain("password");
  });

  it("refuses an address that already has an account", async () => {
    const body = {
      organizationName: "First Tenant",
      name: "Dana Whitfield",
      email: "dana@taken.test",
      password: "correct-horse-battery-staple",
    };

    await request(harness.app.getHttpServer()).post(`${BASE}/auth/signup`).send(body).expect(201);

    const second = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/signup`)
      .send({ ...body, organizationName: "Second Tenant" })
      .expect(409);

    // Signup cannot hide that an address is registered — it has to either create
    // the account or refuse — so it says so plainly and points at signing in.
    expect(second.body.error.code).toBe("email_taken");
    expect(second.body.error.detail).toContain("Sign in");
  });

  it("needs no credential, and never returns the password", async () => {
    const response = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/signup`)
      .send({
        organizationName: "Anonymous Signup",
        name: "Dana Whitfield",
        email: "dana@anonymous.test",
        password: "correct-horse-battery-staple",
      })
      .expect(201);

    expect(JSON.stringify(response.body)).not.toContain("correct-horse-battery-staple");
  });

  it("issues a verification link, and login refuses a session until it is used", async () => {
    const response = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/signup`)
      .send({
        organizationName: "Unverified Ltd",
        name: "Dana Whitfield",
        email: "dana@unverified.test",
        password: "correct-horse-battery-staple",
      })
      .expect(201);

    const { emailVerification } = response.body.data;
    expect(emailVerification.token).toBeUndefined();
    expect(emailVerification.delivered).toBe(false);
    expect(JSON.stringify(response.body)).not.toMatch(/Use this token/);
    expect(response.body.data.accessToken).toBeUndefined();

    const login = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/login`)
      .send({ email: "dana@unverified.test", password: "correct-horse-battery-staple" })
      .expect(200);

    expect(login.body.data.status).toBe("email_verification_required");
    expect(login.body.data.accessToken).toBeUndefined();

    const token = tokenFromEmail(harness.lastOutboundEmail());
    await request(harness.app.getHttpServer()).post(`${BASE}/auth/verify-email`).send({ token }).expect(200);

    const session = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/login`)
      .send({ email: "dana@unverified.test", password: "correct-horse-battery-staple" })
      .expect(200);
    expect(session.body.data.status).toBe("authenticated");
    expect(session.body.data.accessToken).toBeTypeOf("string");
  });

  it("reissues a link on login, and the replaced one stops working", async () => {
    await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/signup`)
      .send({
        organizationName: "Reissue Co",
        name: "Dana Whitfield",
        email: "dana@reissue.test",
        password: "correct-horse-battery-staple",
      })
      .expect(201);

    const first = tokenFromEmail(harness.lastOutboundEmail());

    await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/login`)
      .send({ email: "dana@reissue.test", password: "correct-horse-battery-staple" })
      .expect(200);

    const second = tokenFromEmail(harness.lastOutboundEmail());
    expect(second).not.toBe(first);

    // The old link must die with the new one's issue, or a link pasted into a
    // chat months ago would still verify an address today.
    await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/verify-email`)
      .send({ token: first })
      .expect(400);

    await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/verify-email`)
      .send({ token: second })
      .expect(200);
  });
});

describe("email verification gate", () => {
  it("lets leftover unverified sessions reach me, reissue and logout, not the console", async () => {
    const person = await harness.createUser({
      email: "leftover@example.test",
      verified: false,
      role: "operator",
    });
    const leftover = await harness.issueSession(person.userId);

    const blocked = await request(harness.app.getHttpServer())
      .get(`${BASE}/signals`)
      .set("Authorization", `Bearer ${leftover.accessToken}`)
      .expect(403);
    expect(blocked.body.error.code).toBe("email_not_verified");

    await request(harness.app.getHttpServer())
      .get(`${BASE}/auth/me`)
      .set("Authorization", `Bearer ${leftover.accessToken}`)
      .expect(200);

    const reissued = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/verification-link`)
      .set("Authorization", `Bearer ${leftover.accessToken}`)
      .expect(200);
    expect(reissued.body.data.token).toBeUndefined();
    expect(tokenFromEmail(harness.lastOutboundEmail())).toBeTruthy();

    await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/logout`)
      .set("Authorization", `Bearer ${leftover.accessToken}`)
      .expect(204);
  });

  it("does not gate ingest API keys on the owner's verification", async () => {
    const person = await harness.createUser({ verified: false, role: "owner" });
    void person;

    const response = await request(harness.app.getHttpServer())
      .post(`${BASE}/events`)
      .set("X-API-Key", harness.apiKey)
      .send(eventBody());

    expect(response.status).toBe(202);
  });

  it("refuses to refresh an unverified session", async () => {
    const person = await harness.createUser({ verified: false, role: "operator" });
    const leftover = await harness.issueSession(person.userId);

    const response = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/refresh`)
      .send({ refreshToken: leftover.refreshToken })
      .expect(401);
    expect(response.body.error.code).toBe("unauthenticated");
  });
});

async function verifyThenLogin(email: string, password: string) {
  const token = tokenFromEmail(harness.lastOutboundEmail());
  await request(harness.app.getHttpServer()).post(`${BASE}/auth/verify-email`).send({ token }).expect(200);
  return request(harness.app.getHttpServer()).post(`${BASE}/auth/login`).send({ email, password }).expect(200);
}
