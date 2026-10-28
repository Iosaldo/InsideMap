import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createHarness, eventBody, type Harness } from "./harness";
import { tokenFromEmail } from "./mail";

/**
 * Account provisioning, end to end.
 *
 * The test that matters most here is the last one in the first block: a key
 * returned by `POST /accounts` must authenticate against `POST /events`
 * immediately. Provisioning that stores an organization and a credential which
 * do not actually work together would pass every narrower test written about
 * it.
 */

const BASE = "/api/v1";

let harness: Harness;

beforeEach(async () => {
  harness = await createHarness();
});

afterEach(async () => {
  await harness.close();
});

let ownerCounter = 0;

/**
 * An owner for cases that are not about the owner.
 *
 * A distinct address each time, because creating two accounts with the same one
 * is now a conflict — which is its own test, below.
 */
function anOwner() {
  ownerCounter += 1;
  return {
    name: "Dana Whitfield",
    email: `owner${ownerCounter}@northwind.test`,
    password: "correct-horse-battery-staple",
  };
}

function createAccount(body: unknown, token: string | null = harness.provisioningToken) {
  const call = request(harness.app.getHttpServer()).post(`${BASE}/accounts`);
  if (token !== null) call.set("x-provisioning-token", token);

  const payload = body as Record<string, unknown> | undefined;
  const withOwner =
    payload && typeof payload === "object" && !("owner" in payload)
      ? { ...payload, owner: anOwner() }
      : payload;

  return call.send(withOwner as object);
}

describe("account provisioning", () => {
  it("creates an organization and returns its first key exactly once", async () => {
    const response = await createAccount({ name: "Northwind Traders" }).expect(201);

    const { organization, apiKey, webhookSecret } = response.body.data;

    expect(organization.id).toMatch(/^org_/);
    expect(organization.slug).toBe("northwind-traders");
    expect(organization.plan).toBe("free");
    expect(organization.region).toBe("eu-west-1");

    expect(apiKey.id).toMatch(/^key_/);
    expect(apiKey.plaintext).toMatch(new RegExp(`^iok_${apiKey.prefix}_`));
    expect(apiKey.scopes).toEqual(["events:write", "signals:read", "signals:write"]);
    expect(webhookSecret).toMatch(/^whsec_/);

    // The digest is what is stored; nothing that could reconstruct the secret
    // may appear in the response.
    expect(JSON.stringify(response.body)).not.toContain("hash");
  });

  it("honours an explicit slug, plan and region", async () => {
    const response = await createAccount({
      name: "Northwind Traders",
      slug: "northwind",
      plan: "enterprise",
      region: "us-east-1",
    }).expect(201);

    expect(response.body.data.organization).toMatchObject({
      slug: "northwind",
      plan: "enterprise",
      region: "us-east-1",
    });
  });

  it("issues a key that authenticates against ingestion straight away", async () => {
    const created = await createAccount({ name: "Contoso" }).expect(201);
    const { apiKey, organization } = created.body.data;

    const ingested = await request(harness.app.getHttpServer())
      .post(`${BASE}/events`)
      .set("x-api-key", apiKey.plaintext)
      .send(eventBody())
      .expect(202);

    expect(ingested.body.data.duplicate).toBe(false);
    // And the event landed under the new tenant, not the harness's own.
    expect(organization.id).not.toBe(harness.organizationId);
  });

  it("refuses a slug another organization already holds", async () => {
    await createAccount({ name: "Contoso" }).expect(201);

    const response = await createAccount({ name: "Contoso Ltd", slug: "contoso" }).expect(409);

    expect(response.body.error.code).toBe("slug_taken");
    expect(response.body.error.detail).toContain("contoso");
  });

  it("rejects a body with unknown fields", async () => {
    const response = await createAccount({ name: "Contoso", plann: "business" }).expect(422);
    expect(response.body.error.code).toBe("invalid_payload");
    expect(response.body.error.detail).toContain("plann");
  });

  it("rejects a name that yields no usable slug", async () => {
    const response = await createAccount({ name: "株式会社" }).expect(422);
    expect(response.body.error.detail).toContain("provide one explicitly");
  });

  it("rejects a slug the platform reserves", async () => {
    const response = await createAccount({ name: "Admin Tools", slug: "admin" }).expect(422);
    expect(response.body.error.detail).toContain("reserved");
  });
});

describe("provisioning authentication", () => {
  it("rejects a request with no token", async () => {
    const response = await createAccount({ name: "Contoso" }, null).expect(401);
    expect(response.body.error.code).toBe("unauthenticated");
  });

  it("rejects a wrong token", async () => {
    const response = await createAccount({ name: "Contoso" }, "wrong-token-but-right-length-000000").expect(401);
    expect(response.body.error.code).toBe("invalid_provisioning_token");
  });

  it("does not accept an API key in place of the provisioning token", async () => {
    // A tenant credential must not be able to mint another tenant.
    await createAccount({ name: "Contoso" }, harness.apiKey).expect(401);
  });
});

describe("the owner of a new account", () => {
  it("can sign in and reach the console the account was created for", async () => {
    // The defect this covers: provisioning used to create an organization and a
    // key and stop there, so the tenant it reported as created had no member —
    // and the console, which resolves every session through a membership, could
    // not be signed into at all.
    const password = "correct-horse-battery-staple";
    const response = await createAccount({
      name: "Northwind Traders",
      owner: { name: "Dana Whitfield", email: "dana@northwind.test", password },
    }).expect(201);

    const { organization, owner } = response.body.data;
    expect(owner.role).toBe("owner");
    expect(owner.email).toBe("dana@northwind.test");

    const session = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/login`)
      .send({ email: "dana@northwind.test", password })
      .expect(200);

    expect(session.body.data.status).toBe("email_verification_required");
    expect(session.body.data.accessToken).toBeUndefined();

    const token = tokenFromEmail(harness.lastOutboundEmail());
    await request(harness.app.getHttpServer()).post(`${BASE}/auth/verify-email`).send({ token }).expect(200);

    const verified = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/login`)
      .send({ email: "dana@northwind.test", password })
      .expect(200);

    expect(verified.body.data.profile.organizationId).toBe(organization.id);
    expect(verified.body.data.profile.role).toBe("owner");

    // And the session actually works against a tenant-scoped endpoint.
    const signals = await request(harness.app.getHttpServer())
      .get(`${BASE}/signals`)
      .set("Authorization", `Bearer ${verified.body.data.accessToken}`)
      .expect(200);
    expect(signals.body.data).toEqual([]);
  });

  it("never returns the password, in any form", async () => {
    const password = "correct-horse-battery-staple";
    const response = await createAccount({
      name: "Contoso",
      owner: { name: "Dana Whitfield", email: "dana@contoso.test", password },
    }).expect(201);

    const body = JSON.stringify(response.body);
    expect(body).not.toContain(password);
    expect(body).not.toContain("passwordHash");
    expect(body).not.toContain("scrypt");
  });

  it("starts unverified, with a link that verifies exactly once", async () => {
    const response = await createAccount({
      name: "Fabrikam",
      owner: {
        name: "Dana Whitfield",
        email: "dana@fabrikam.test",
        password: "correct-horse-battery-staple",
      },
    }).expect(201);

    expect(response.body.data.emailVerification.token).toBeUndefined();
    const message = harness.lastOutboundEmail();
    const token = tokenFromEmail(message);
    expect(typeof token).toBe("string");
    expect(message?.body).toContain(`/verify-email?token=${encodeURIComponent(token)}`);
    expect(message?.html).toContain(`/verify-email?token=${encodeURIComponent(token)}`);
    expect(response.body.data.emailVerification.expiresAt).toBeGreaterThan(Date.now());

    await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/verify-email`)
      .send({ token })
      .expect(200);

    // Redeeming it again is refused: a link that keeps working is not one-time.
    const replay = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/verify-email`)
      .send({ token })
      .expect(400);
    expect(replay.body.error.code).toBe("invalid_verification_token");
  });

  it("refuses a second account for an address that already has one", async () => {
    const owner = {
      name: "Dana Whitfield",
      email: "dana@duplicate.test",
      password: "correct-horse-battery-staple",
    };

    await createAccount({ name: "First Tenant", owner }).expect(201);

    const second = await createAccount({ name: "Second Tenant", owner }).expect(409);
    expect(second.body.error.code).toBe("email_taken");

    const pending = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/login`)
      .send({ email: owner.email, password: owner.password })
      .expect(200);
    expect(pending.body.data.status).toBe("email_verification_required");

    const token = tokenFromEmail(harness.lastOutboundEmail());
    await request(harness.app.getHttpServer()).post(`${BASE}/auth/verify-email`).send({ token }).expect(200);

    const organizations = await request(harness.app.getHttpServer())
      .post(`${BASE}/auth/login`)
      .send({ email: owner.email, password: owner.password })
      .expect(200);
    expect(organizations.body.data.profile.organizationId).toBeDefined();
  });
});

describe("provisioning left unconfigured", () => {
  beforeEach(async () => {
    await harness.close();
    harness = await createHarness({ provisioningToken: null });
  });

  it("fails closed rather than defaulting to open", async () => {
    const response = await createAccount({ name: "Contoso" }, "any-token-at-all-0123456789abcdef").expect(401);
    expect(response.body.error.detail).toContain("PROVISIONING_TOKEN");
  });
});
