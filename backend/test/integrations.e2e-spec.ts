import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createHarness, type Harness } from "./harness";
import { WebhookSignatureService } from "../src/modules/auth/webhook-signature.service";

/**
 * Integrations, end to end.
 *
 * Two concerns dominate: that no response ever carries credential material, and
 * that health reflects observed deliveries rather than the state column an
 * operator set months ago. The second is the product's own premise applied to
 * itself — an integration marked connected that has delivered nothing for a day
 * is exactly the silent failure InsideMap exists to surface.
 */

const BASE = "/api/v1";
const signatures = new WebhookSignatureService();

let harness: Harness;

async function tokenFor(role: string, organizationId?: string): Promise<string> {
  const person = await harness.createUser({ role, organizationId });
  const session = await harness.signIn(person.email, person.password);
  return session.accessToken;
}

async function ingest(count: number, outcome: "success" | "failure" = "success"): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    await request(harness.app.getHttpServer())
      .post(`${BASE}/events`)
      .set("X-API-Key", harness.apiKey)
      .send({
        source: "checkout-service",
        eventType: "checkout.payment.completed",
        timestamp: new Date().toISOString(),
        outcome,
        durationMs: 200,
        sourceEventId: `${outcome}-${i}-${Math.random()}`,
      })
      .expect((response) => {
        if (response.status >= 400) throw new Error(`ingest failed: ${response.status}`);
      });
  }
}

beforeEach(async () => {
  harness = await createHarness({
    scopes: ["events:write", "events:read", "integrations:read", "integrations:write"],
  });
});

afterEach(async () => {
  await harness.close();
});

describe("credential safety", () => {
  it("never returns credential material in any response", async () => {
    harness.seedIntegration({ id: "int_1" });
    const token = await tokenFor("admin");

    const responses = await Promise.all([
      request(harness.app.getHttpServer())
        .get(`${BASE}/integrations`)
        .set("Authorization", `Bearer ${token}`)
        .expect(200),
      request(harness.app.getHttpServer())
        .get(`${BASE}/integrations/int_1`)
        .set("Authorization", `Bearer ${token}`)
        .expect(200),
      request(harness.app.getHttpServer())
        .post(`${BASE}/integrations/int_1/test`)
        .set("Authorization", `Bearer ${token}`)
        .expect(200),
    ]);

    for (const response of responses) {
      const body = JSON.stringify(response.body);

      // The actual secret material this deployment holds.
      expect(body).not.toContain(harness.apiKey);
      expect(body).not.toContain(harness.webhookSecret);
      // And the field names, so a future column cannot leak one in silently.
      expect(body).not.toContain("webhookSecret");
      expect(body).not.toContain("apiKeyId");
      expect(body).not.toContain("hash");
    }
  });
});

describe("health from observed deliveries", () => {
  it("reports unknown, not healthy, for an integration that has never delivered", async () => {
    harness.seedIntegration({ id: "int_new", state: "connected", lastEventAt: null });
    const token = await tokenFor("admin");

    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/integrations/int_new`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    // The state column says connected. Nothing has arrived. Health must not
    // repeat the column back as if it were a measurement.
    expect(response.body.data.state).toBe("connected");
    expect(response.body.data.health).toBe("unknown");
    expect(response.body.data.eventsProcessed24h).toBeNull();
    expect(response.body.data.errorRatePct).toBeNull();
    expect(response.body.data.ingestLagSeconds).toBeNull();
  });

  it("reports normal once deliveries are arriving", async () => {
    harness.seedIntegration({ id: "int_live" });
    await ingest(10);
    const token = await tokenFor("admin");

    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/integrations/int_live`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(response.body.data.health).toBe("normal");
    expect(response.body.data.eventsProcessed24h).toBe(10);
    expect(response.body.data.errorRatePct).toBe(0);
    expect(response.body.data.ingestLagSeconds).not.toBeNull();
  });

  it("reports critical when deliveries are mostly failing", async () => {
    harness.seedIntegration({ id: "int_bad" });
    await ingest(2);
    await ingest(8, "failure");
    const token = await tokenFor("admin");

    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/integrations/int_bad`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(response.body.data.health).toBe("critical");
    expect(response.body.data.errorRatePct).toBeCloseTo(80, 1);
  });

  it("reports unknown for a disconnected integration rather than healthy or broken", async () => {
    harness.seedIntegration({ id: "int_off", state: "disconnected" });
    const token = await tokenFor("admin");

    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/integrations/int_off`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    // Nothing is wrong; nothing is being watched either.
    expect(response.body.data.health).toBe("unknown");
  });
});

describe("connectivity report", () => {
  it("states what was observed rather than probing the provider", async () => {
    harness.seedIntegration({ id: "int_report" });
    await ingest(3);
    const token = await tokenFor("admin");

    const response = await request(harness.app.getHttpServer())
      .post(`${BASE}/integrations/int_report/test`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(response.body.data.findings.join(" ")).toContain("3 events observed");
    expect(response.body.data.checkedAt).toBeGreaterThan(0);
  });

  it("says plainly when nothing has ever been delivered", async () => {
    harness.seedIntegration({ id: "int_silent", lastEventAt: null });
    const token = await tokenFor("admin");

    const response = await request(harness.app.getHttpServer())
      .post(`${BASE}/integrations/int_silent/test`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(response.body.data.findings.join(" ")).toContain("Nothing has ever been delivered");
  });

  it("flags a missing credential, which no delivery could authenticate against", async () => {
    harness.seedIntegration({ id: "int_nokey", apiKeyId: null });
    const token = await tokenFor("admin");

    const response = await request(harness.app.getHttpServer())
      .post(`${BASE}/integrations/int_nokey/test`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(response.body.data.findings.join(" ")).toContain("No credential is attached");
  });
});

describe("lifecycle", () => {
  it("disconnects and reconnects through the same transition", async () => {
    harness.seedIntegration({ id: "int_cycle" });
    const token = await tokenFor("admin");

    const off = await request(harness.app.getHttpServer())
      .post(`${BASE}/integrations/int_cycle/disconnect`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(off.body.data.state).toBe("disconnected");

    const on = await request(harness.app.getHttpServer())
      .post(`${BASE}/integrations/int_cycle/connect`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(on.body.data.state).toBe("connected");
    expect(on.body.data.connectedAt).toBeGreaterThan(0);
  });

  it("deletes, and the integration stops existing", async () => {
    harness.seedIntegration({ id: "int_gone" });
    const token = await tokenFor("admin");

    await request(harness.app.getHttpServer())
      .delete(`${BASE}/integrations/int_gone`)
      .set("Authorization", `Bearer ${token}`)
      .expect(204);

    await request(harness.app.getHttpServer())
      .get(`${BASE}/integrations/int_gone`)
      .set("Authorization", `Bearer ${token}`)
      .expect(404);
  });

  it("404s for an integration that does not exist", async () => {
    const token = await tokenFor("admin");
    await request(harness.app.getHttpServer())
      .get(`${BASE}/integrations/int_nope`)
      .set("Authorization", `Bearer ${token}`)
      .expect(404);
  });
});

describe("authorization", () => {
  it("refuses an anonymous caller", async () => {
    await request(harness.app.getHttpServer()).get(`${BASE}/integrations`).expect(401);
  });

  it.each(["viewer", "analyst", "operator"])(
    "refuses a %s, for whom connected infrastructure is not operational data",
    async (role) => {
      harness.seedIntegration({ id: "int_rbac" });
      const token = await tokenFor(role);

      await request(harness.app.getHttpServer())
        .get(`${BASE}/integrations`)
        .set("Authorization", `Bearer ${token}`)
        .expect(403);
    },
  );

  it("refuses a machine credential on every write", async () => {
    harness.seedIntegration({ id: "int_key" });

    for (const path of ["connect", "disconnect"]) {
      await request(harness.app.getHttpServer())
        .post(`${BASE}/integrations/int_key/${path}`)
        .set("X-API-Key", harness.apiKey)
        .expect(403);
    }

    await request(harness.app.getHttpServer())
      .delete(`${BASE}/integrations/int_key`)
      .set("X-API-Key", harness.apiKey)
      .expect(403);
  });
});

describe("organization isolation", () => {
  const OTHER_ORG = "org_other_integrations";

  it("hides another organization's integrations and refuses every operation on them", async () => {
    harness.seedIntegration({
      id: "int_foreign",
      name: "Confidential Warehouse",
      organizationId: OTHER_ORG,
    });

    const outsider = await tokenFor("admin");

    const list = await request(harness.app.getHttpServer())
      .get(`${BASE}/integrations`)
      .set("Authorization", `Bearer ${outsider}`)
      .expect(200);

    // Which systems a company has connected is infrastructure information.
    expect(JSON.stringify(list.body)).not.toContain("Confidential Warehouse");

    await request(harness.app.getHttpServer())
      .get(`${BASE}/integrations/int_foreign`)
      .set("Authorization", `Bearer ${outsider}`)
      .expect(404);

    for (const path of ["test", "connect", "disconnect"]) {
      await request(harness.app.getHttpServer())
        .post(`${BASE}/integrations/int_foreign/${path}`)
        .set("Authorization", `Bearer ${outsider}`)
        .expect(404);
    }

    await request(harness.app.getHttpServer())
      .delete(`${BASE}/integrations/int_foreign`)
      .set("Authorization", `Bearer ${outsider}`)
      .expect(404);
  });

  it("leaves the foreign integration untouched after a refused delete", async () => {
    harness.seedIntegration({ id: "int_foreign2", organizationId: OTHER_ORG });

    const outsider = await tokenFor("admin");
    await request(harness.app.getHttpServer())
      .delete(`${BASE}/integrations/int_foreign2`)
      .set("Authorization", `Bearer ${outsider}`)
      .expect(404);

    const insider = await tokenFor("admin", OTHER_ORG);
    await request(harness.app.getHttpServer())
      .get(`${BASE}/integrations/int_foreign2`)
      .set("Authorization", `Bearer ${insider}`)
      .expect(200);
  });
});

describe("catalogue", () => {
  it("lists connectors and marks the ones this organization already has", async () => {
    harness.seedIntegration({ id: "int_1", vendor: "stripe" });
    const token = await tokenFor("admin");

    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/integrations/catalogue`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    const entries = response.body.data as Array<{
      vendor: string;
      connected: boolean;
      integrationId: string | null;
    }>;

    expect(entries.length).toBeGreaterThan(0);

    const stripe = entries.find((entry) => entry.vendor === "stripe");
    expect(stripe).toMatchObject({ connected: true, integrationId: "int_1" });

    // Everything else is offered, so the console does not hide connectors just
    // because one of them happens to be present.
    const github = entries.find((entry) => entry.vendor === "github");
    expect(github).toMatchObject({ connected: false, integrationId: null });
  });

  it("does not read `catalogue` as an integration id", async () => {
    const token = await tokenFor("admin");

    // Route order regression: declared after `@Get(":id")` this returns 404,
    // because `catalogue` matches the id parameter first.
    await request(harness.app.getHttpServer())
      .get(`${BASE}/integrations/catalogue`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);
  });

  it("does not leak another organization's integrations through `connected`", async () => {
    harness.seedIntegration({ id: "int_other", vendor: "stripe", organizationId: "org_other" });
    const token = await tokenFor("admin");

    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/integrations/catalogue`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    const stripe = (response.body.data as Array<{ vendor: string; connected: boolean }>).find(
      (entry) => entry.vendor === "stripe",
    );
    expect(stripe?.connected).toBe(false);
  });

  it("refuses an unauthenticated caller", async () => {
    await request(harness.app.getHttpServer()).get(`${BASE}/integrations/catalogue`).expect(401);
  });
});

describe("connecting a source", () => {
  function connect(token: string, body: Record<string, unknown> = { vendor: "stripe" }) {
    return request(harness.app.getHttpServer())
      .post(`${BASE}/integrations`)
      .set("Authorization", `Bearer ${token}`)
      .send(body);
  }

  it("returns a webhook endpoint and a signing secret", async () => {
    const token = await tokenFor("admin");

    const response = await connect(token).expect(201);
    const { integration, webhookUrl, signingSecret } = response.body.data;

    expect(integration).toMatchObject({ vendor: "stripe", state: "connected" });
    // Nothing has been delivered yet, and claiming otherwise is the failure this
    // product exists to catch.
    expect(integration.health).toBe("unknown");
    expect(integration.eventsProcessed24h).toBeNull();

    expect(signingSecret).toEqual(expect.any(String));
    expect(webhookUrl).toContain("/webhooks/stripe/");
  });

  it("mints a credential that actually authenticates a delivery", async () => {
    const token = await tokenFor("admin");
    const { webhookUrl, signingSecret } = (await connect(token).expect(201)).body.data;

    // The whole point of the flow: what was handed over has to work at the
    // provider. A create that returns a plausible URL and a dead secret would
    // pass every other assertion here.
    const handle = webhookUrl.split("/").pop() as string;
    const body = {
      id: "evt_connect_1",
      type: "payment_intent.payment_failed",
      created: Math.floor(Date.now() / 1000),
      data: { object: { id: "pi_1", object: "payment_intent" } },
    };
    const raw = Buffer.from(JSON.stringify(body), "utf8");
    const signature = signatures.sign(signingSecret, raw, Date.now());

    await request(harness.app.getHttpServer())
      .post(`${BASE}/webhooks/stripe/${handle}`)
      .set("Content-Type", "application/json")
      .set("stripe-signature", signature)
      .send(JSON.stringify(body))
      .expect(202);
  });

  it("never returns the signing secret again", async () => {
    const token = await tokenFor("admin");
    const created = (await connect(token).expect(201)).body.data;
    const secret = created.signingSecret as string;

    const later = await Promise.all([
      request(harness.app.getHttpServer())
        .get(`${BASE}/integrations`)
        .set("Authorization", `Bearer ${token}`)
        .expect(200),
      request(harness.app.getHttpServer())
        .get(`${BASE}/integrations/${created.integration.id}`)
        .set("Authorization", `Bearer ${token}`)
        .expect(200),
    ]);

    for (const response of later) {
      expect(JSON.stringify(response.body)).not.toContain(secret);
    }
  });

  it("refuses a vendor that is not in the catalogue", async () => {
    const token = await tokenFor("admin");

    const response = await connect(token, { vendor: "definitely-not-a-connector" }).expect(400);
    expect(response.body.error.code).toBe("validation_failed");
  });

  it("refuses a second copy of a vendor already connected", async () => {
    const token = await tokenFor("admin");
    await connect(token).expect(201);

    const response = await connect(token).expect(409);
    expect(response.body.error.code).toBe("integration_exists");
  });

  it("marks the connector as connected in the catalogue afterwards", async () => {
    const token = await tokenFor("admin");
    await connect(token).expect(201);

    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/integrations/catalogue`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    const stripe = (response.body.data as Array<{ vendor: string; connected: boolean }>).find(
      (entry) => entry.vendor === "stripe",
    );
    expect(stripe?.connected).toBe(true);
  });

  it("refuses a caller without permission", async () => {
    const token = await tokenFor("viewer");
    await connect(token).expect(403);
  });
});
