import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { totpCode } from "../src/modules/auth/totp";
import { createHarness, type Harness } from "./harness";

/**
 * TOTP enrolment, the sign-in challenge, organization enforcement, backup
 * codes, and an administrator reset.
 *
 * The claim is that a second factor is actually required: a correct password
 * is not a session when MFA is on, `requireMfa` cannot be stored unless it is
 * honoured, and a backup code works once.
 */

let harness: Harness;

beforeEach(async () => {
  harness = await createHarness({
    scopes: ["events:write", "signals:read", "members:read", "members:write"],
  });
});

afterEach(async () => {
  await harness.close();
});

const BASE = "/api/v1";

describe("MFA enrolment and sign-in", () => {
  it("does not issue a session until the authenticator code is confirmed, then requires it at login", async () => {
    const person = await harness.createUser({ role: "operator", email: "mfa-user@example.test" });
    const session = await harness.signIn(person.email, person.password);

    const setup = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/mfa/enroll`)
      .set("Authorization", `Bearer ${session.accessToken}`)
      .expect(200);

    expect(setup.body.data.secret).toMatch(/^[A-Z2-7]+$/);
    expect(setup.body.data.otpauthUrl).toContain("otpauth://totp/");

    const code = totpCode(setup.body.data.secret, Date.now());
    const confirmed = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/mfa/confirm`)
      .set("Authorization", `Bearer ${session.accessToken}`)
      .send({ code })
      .expect(200);

    expect(confirmed.body.data.mfaEnabled).toBe(true);
    expect(confirmed.body.data.backupCodes).toHaveLength(8);
    expect(JSON.stringify(confirmed.body)).not.toContain(setup.body.data.secret);

    const login = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/login`)
      .send({ email: person.email, password: person.password })
      .expect(200);

    expect(login.body.data.status).toBe("mfa_required");
    expect(login.body.data.accessToken).toBeUndefined();
    expect(login.body.data.mfaToken).toBeTypeOf("string");

    const wrong = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/mfa/verify`)
      .send({ mfaToken: login.body.data.mfaToken, code: "000000" })
      .expect(401);

    expect(wrong.body.error.code).toBe("unauthenticated");

    const totp = totpCode(setup.body.data.secret, Date.now());
    const verified = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/mfa/verify`)
      .send({ mfaToken: login.body.data.mfaToken, code: totp })
      .expect(200);

    expect(verified.body.data.accessToken).toBeTypeOf("string");
    expect(verified.body.data.profile.user.mfaEnabled).toBe(true);
  });

  it("accepts a backup code once, then refuses it", async () => {
    const person = await harness.createUser({ role: "operator", email: "mfa-backup@example.test" });
    const session = await harness.signIn(person.email, person.password);

    const setup = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/mfa/enroll`)
      .set("Authorization", `Bearer ${session.accessToken}`)
      .expect(200);

    const confirmed = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/mfa/confirm`)
      .set("Authorization", `Bearer ${session.accessToken}`)
      .send({ code: totpCode(setup.body.data.secret, Date.now()) })
      .expect(200);

    const backup = confirmed.body.data.backupCodes[0] as string;

    const login = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/login`)
      .send({ email: person.email, password: person.password })
      .expect(200);

    const first = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/mfa/verify`)
      .send({ mfaToken: login.body.data.mfaToken, code: backup })
      .expect(200);

    expect(first.body.data.accessToken).toBeTypeOf("string");

    const again = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/login`)
      .send({ email: person.email, password: person.password })
      .expect(200);

    await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/mfa/verify`)
      .send({ mfaToken: again.body.data.mfaToken, code: backup })
      .expect(401);
  });
});

describe("requireMfa", () => {
  it("refuses to turn the requirement on until the actor has a second factor", async () => {
    const owner = await harness.createUser({ role: "owner", email: "mfa-owner-plain@example.test" });
    const session = await harness.signIn(owner.email, owner.password);

    const refused = await request(harness.app.getHttpServer())
      .patch(`${BASE}/settings`)
      .set("Authorization", `Bearer ${session.accessToken}`)
      .send({ requireMfa: true })
      .expect(409);

    expect(refused.body.error.code).toBe("invalid_state");
  });

  it("forces enrolment at the next sign-in, then issues a session", async () => {
    const owner = await harness.createUser({ role: "owner", email: "mfa-owner@example.test" });
    const member = await harness.createUser({ role: "operator", email: "mfa-forced@example.test" });
    const ownerSession = await harness.signIn(owner.email, owner.password);

    const setup = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/mfa/enroll`)
      .set("Authorization", `Bearer ${ownerSession.accessToken}`)
      .expect(200);

    await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/mfa/confirm`)
      .set("Authorization", `Bearer ${ownerSession.accessToken}`)
      .send({ code: totpCode(setup.body.data.secret, Date.now()) })
      .expect(200);

    await request(harness.app.getHttpServer())
      .patch(`${BASE}/settings`)
      .set("Authorization", `Bearer ${ownerSession.accessToken}`)
      .send({ requireMfa: true })
      .expect(200);

    const login = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/login`)
      .send({ email: member.email, password: member.password })
      .expect(200);

    expect(login.body.data.status).toBe("mfa_enrollment_required");
    expect(login.body.data.accessToken).toBeUndefined();

    const enrolment = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/mfa/enroll-begin`)
      .send({ mfaToken: login.body.data.mfaToken })
      .expect(200);

    const completed = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/mfa/enroll-complete`)
      .send({
        mfaToken: login.body.data.mfaToken,
        code: totpCode(enrolment.body.data.secret, Date.now()),
      })
      .expect(200);

    expect(completed.body.data.accessToken).toBeTypeOf("string");
    expect(completed.body.data.backupCodes).toHaveLength(8);
  });

  it("lets an administrator reset a member's factor", async () => {
    const owner = await harness.createUser({ role: "owner", email: "mfa-reset-owner@example.test" });
    const member = await harness.createUser({ role: "operator", email: "mfa-reset-member@example.test" });
    const memberSession = await harness.signIn(member.email, member.password);

    const setup = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/mfa/enroll`)
      .set("Authorization", `Bearer ${memberSession.accessToken}`)
      .expect(200);

    await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/mfa/confirm`)
      .set("Authorization", `Bearer ${memberSession.accessToken}`)
      .send({ code: totpCode(setup.body.data.secret, Date.now()) })
      .expect(200);

    const ownerSession = await harness.signIn(owner.email, owner.password);
    await request(harness.app.getHttpServer())
      .post(`${BASE}/members/${member.userId}/mfa/reset`)
      .set("Authorization", `Bearer ${ownerSession.accessToken}`)
      .expect(200);

    const login = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/login`)
      .send({ email: member.email, password: member.password })
      .expect(200);

    expect(login.body.data.status).toBe("authenticated");
    expect(login.body.data.accessToken).toBeTypeOf("string");
  });
});
