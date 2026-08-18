import request from "supertest";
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
  });
});
