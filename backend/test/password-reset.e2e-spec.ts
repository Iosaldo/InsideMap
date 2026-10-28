import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createHarness, type Harness } from "./harness";
import { tokenFromEmail } from "./mail";

/**
 * Password reset, end to end.
 *
 * This flow bypasses the password entirely, so it is the most valuable thing an
 * attacker can trigger. Almost every test below is about what it refuses to
 * reveal or refuses to allow, rather than about the happy path.
 */

const BASE = "/api/v1";

let harness: Harness;

async function requestReset(email: string) {
  return request(harness.app.getHttpServer())
    .post(`${BASE}/auth/forgot-password`)
    .send({ email })
    .expect(200);
}

beforeEach(async () => {
  harness = await createHarness({ scopes: ["events:write", "signals:read"] });
});

afterEach(async () => {
  await harness.close();
});

describe("not disclosing who has an account", () => {
  it("answers identically for a known and an unknown address", async () => {
    const person = await harness.createUser({ email: "known@example.test" });

    const known = await requestReset(person.email);
    const unknown = await requestReset("nobody-at-all@example.test");

    expect(Object.keys(known.body.data).sort()).toEqual(["delivered"]);
    expect(Object.keys(unknown.body.data).sort()).toEqual(["delivered"]);
    expect(known.body.data.delivered).toBe(false);
    expect(unknown.body.data.delivered).toBe(false);
    expect(known.body.data.token).toBeUndefined();
    expect(JSON.stringify(known.body)).not.toMatch(/Use this token/);
  });

  it("answers the same way for a malformed address", async () => {
    // A validation error here would distinguish "not an address" from "no such
    // account", which is the same disclosure by another route.
    const response = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/forgot-password`)
      .send({ email: "not-an-address" })
      .expect(200);

    expect(response.body.data.delivered).toBe(false);
    expect(response.body.data.token).toBeUndefined();
  });

  it("issues nothing for a suspended account", async () => {
    const person = await harness.createUser({ email: "suspended@example.test", status: "suspended" });

    const response = await requestReset(person.email);

    // A reset must not be a way to turn a suspended account back into a usable
    // one.
    expect(response.body.data.token).toBeUndefined();
  });
});

describe("redeeming a link", () => {
  it("sets the new password and lets the person sign in with it", async () => {
    const person = await harness.createUser({ email: "reset-me@example.test" });
    await requestReset(person.email);
    const message = harness.lastOutboundEmail();
    const token = tokenFromEmail(message);
    expect(message?.body).toContain(`/reset-password?token=${encodeURIComponent(token)}`);
    expect(message?.html).toContain(`/reset-password?token=${encodeURIComponent(token)}`);

    await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/reset-password`)
      .send({ token, password: "a-brand-new-password" })
      .expect(200);

    await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/login`)
      .send({ email: person.email, password: "a-brand-new-password" })
      .expect(200);

    // And the old one stops working.
    await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/login`)
      .send({ email: person.email, password: person.password })
      .expect(401);
  });

  it("revokes every existing session, not just other ones", async () => {
    const person = await harness.createUser({ email: "signed-in@example.test" });
    const session = await harness.signIn(person.email, person.password);

    // The session is live before the reset.
    await request(harness.app.getHttpServer())
      .get(`${BASE}/auth/me`)
      .set("Authorization", `Bearer ${session.accessToken}`)
      .expect(200);

    await requestReset(person.email);
    const token = tokenFromEmail(harness.lastOutboundEmail());
    await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/reset-password`)
      .send({ token, password: "another-new-password" })
      .expect(200);

    // Whoever forced the reset may be holding a session right now — which is
    // usually why a reset is happening at all — so the refresh token must be
    // dead even though the short-lived access token has not expired yet.
    await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/refresh`)
      .send({ refreshToken: session.refreshToken })
      .expect(401);
  });

  it("refuses a token that has already been used", async () => {
    const person = await harness.createUser({ email: "once@example.test" });
    await requestReset(person.email);
    const token = tokenFromEmail(harness.lastOutboundEmail());

    await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/reset-password`)
      .send({ token, password: "first-new-password" })
      .expect(200);

    await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/reset-password`)
      .send({ token, password: "second-new-password" })
      .expect(400);
  });

  it("invalidates the previous link when a new one is issued", async () => {
    const person = await harness.createUser({ email: "twice@example.test" });

    await requestReset(person.email);
    const first = tokenFromEmail(harness.lastOutboundEmail());
    await requestReset(person.email);
    const second = tokenFromEmail(harness.lastOutboundEmail());

    // A link sitting in an old inbox — or in one somebody else now controls —
    // stops working the moment another is asked for.
    await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/reset-password`)
      .send({ token: first, password: "using-the-old-link" })
      .expect(400);

    await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/reset-password`)
      .send({ token: second, password: "using-the-new-link" })
      .expect(200);
  });

  it("refuses an unknown token with the same answer as a spent one", async () => {
    const person = await harness.createUser({ email: "uniform@example.test" });
    await requestReset(person.email);
    const token = tokenFromEmail(harness.lastOutboundEmail());

    await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/reset-password`)
      .send({ token, password: "a-valid-new-password" })
      .expect(200);

    const spent = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/reset-password`)
      .send({ token, password: "a-valid-new-password" })
      .expect(400);

    const unknown = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/reset-password`)
      .send({ token: "completely-made-up-token", password: "a-valid-new-password" })
      .expect(400);

    // Distinguishing them would tell someone guessing that a token exists.
    expect(spent.body.error.code).toBe(unknown.body.error.code);
    expect(spent.body.error.message).toBe(unknown.body.error.message);
  });

  it("enforces the password floor where the password is set", async () => {
    const person = await harness.createUser({ email: "short@example.test" });
    await requestReset(person.email);
    const token = tokenFromEmail(harness.lastOutboundEmail());

    await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/reset-password`)
      .send({ token, password: "short" })
      .expect(422);
  });
});

describe("rate limiting", () => {
  it("stops a script from walking a list of addresses for free", async () => {
    // The public rate limit keys on address and path, so the twenty-first
    // request in a minute is refused whatever address it names.
    let limited = false;

    for (let i = 0; i < 30; i += 1) {
      const response = await request(harness.app.getHttpServer())
        .post(`${BASE}/auth/forgot-password`)
        .send({ email: `probe-${i}@example.test` });

      if (response.status === 429) {
        limited = true;
        break;
      }
    }

    expect(limited).toBe(true);
  });
});
