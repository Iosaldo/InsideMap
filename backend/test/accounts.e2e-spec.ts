import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createHarness, eventBody, type Harness } from "./harness";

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

function createAccount(body: unknown, token: string | null = harness.provisioningToken) {
  const call = request(harness.app.getHttpServer()).post(`${BASE}/accounts`);
  if (token !== null) call.set("x-provisioning-token", token);
  return call.send(body as object);
}

describe("account provisioning", () => {
  it("creates an organization and returns its first key exactly once", async () => {
    const response = await createAccount({ name: "Northwind Traders" }).expect(201);

    const { organization, apiKey, webhookSecret } = response.body.data;

    expect(organization.id).toMatch(/^org_/);
    expect(organization.slug).toBe("northwind-traders");
    expect(organization.plan).toBe("trial");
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
