import { createHmac } from "node:crypto";

import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createHarness, type Harness } from "./harness";
import { ConnectorError } from "../src/modules/integrations/connectors/connector";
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
    expect(response.body.data.businessFailures24h).toBeNull();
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
    expect(response.body.data.businessFailures24h).toBe(0);
    expect(response.body.data.ingestLagSeconds).not.toBeNull();
  });

  it("does not treat a business failure as an integration error", async () => {
    harness.seedIntegration({ id: "int_biz" });
    await ingest(1);
    await ingest(1, "failure");
    const token = await tokenFor("admin");

    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/integrations/int_biz`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(response.body.data.health).toBe("normal");
    expect(response.body.data.errorRatePct).toBe(0);
    expect(response.body.data.businessFailures24h).toBe(1);
  });

  it("reports critical when deliveries fail during processing", async () => {
    harness.seedIntegration({ id: "int_bad" });
    await harness.seedEvents({ count: 2, source: "checkout-service" });
    await harness.seedEvents({ count: 8, source: "checkout-service", processingStatus: "failed" });
    const token = await tokenFor("admin");

    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/integrations/int_bad`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(response.body.data.health).toBe("critical");
    expect(response.body.data.errorRatePct).toBeCloseTo(80, 1);
    expect(response.body.data.businessFailures24h).toBe(0);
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
    expect(response.body.data.findings.join(" ")).not.toContain("failed during processing");
    expect(response.body.data.checkedAt).toBeGreaterThan(0);
  });

  it("distinguishes a business failure from a processing failure", async () => {
    harness.seedIntegration({ id: "int_diag" });
    await ingest(1, "failure");
    await harness.seedEvents({ count: 1, source: "checkout-service", processingStatus: "failed" });
    const token = await tokenFor("admin");

    const response = await request(harness.app.getHttpServer())
      .post(`${BASE}/integrations/int_diag/test`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    const findings = response.body.data.findings.join(" ");
    expect(findings).toContain("2 events observed");
    expect(findings).toContain("1 of them failed during processing");
    expect(findings).toContain("1 of them reported a business failure");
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

  it("edits the name and replaces settings wholesale", async () => {
    // Seeded with `{ region: "eu-west-1" }`, which the patch must not merge with.
    harness.seedIntegration({ id: "int_edit" });
    const token = await tokenFor("admin");

    const patched = await request(harness.app.getHttpServer())
      .patch(`${BASE}/integrations/int_edit`)
      .set("Authorization", `Bearer ${token}`)
      .send({ name: "Checkout (EU)", settings: { environment: "production", retries: 3 } })
      .expect(200);

    expect(patched.body.data.name).toBe("Checkout (EU)");
    expect(patched.body.data.settings).toEqual({ environment: "production", retries: 3 });

    const read = await request(harness.app.getHttpServer())
      .get(`${BASE}/integrations/int_edit`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(read.body.data.name).toBe("Checkout (EU)");
    expect(read.body.data.settings.region).toBeUndefined();
    // The lifecycle is not this route's to move.
    expect(read.body.data.state).toBe("connected");
  });

  it("refuses a setting that is not a scalar, and an empty patch", async () => {
    harness.seedIntegration({ id: "int_bad" });
    const token = await tokenFor("admin");

    await request(harness.app.getHttpServer())
      .patch(`${BASE}/integrations/int_bad`)
      .set("Authorization", `Bearer ${token}`)
      .send({ settings: { nested: { deep: true } } })
      .expect(400);

    await request(harness.app.getHttpServer())
      .patch(`${BASE}/integrations/int_bad`)
      .set("Authorization", `Bearer ${token}`)
      .send({})
      .expect(400);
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

/**
 * Connecting by authorizing at the provider.
 *
 * A stub connector stands in for GitHub — a test that reached api.github.com
 * would be testing GitHub — but everything else is real: the controller, the
 * guards, the encrypted state, the credential store, the lifecycle.
 */
describe("connecting by authorization", () => {
  /** Records what the flow asked the provider to do, so it can be asserted on. */
  interface StubCalls {
    subscribed: Array<{ resourceId: string; deliveryUrl: string; secret: string }>;
    unsubscribed: Array<{ resourceId: string; subscriptionId: string }>;
  }

  function stubConnector(calls: StubCalls) {
    return {
      vendor: "github",
      label: "GitHub",
      authMode: "oauth" as const,
      authorizeUrl: (input: { state: string; redirectUri: string; scopes: string }) =>
        `https://github.test/login?state=${encodeURIComponent(input.state)}` +
        `&scope=${encodeURIComponent(input.scopes)}` +
        `&redirect_uri=${encodeURIComponent(input.redirectUri)}`,
      exchange: async () => ({
        accessToken: "gho_stub_token",
        refreshToken: null,
        expiresAt: null,
        scopes: ["repo", "admin:repo_hook"],
      }),
      listResources: async () => [
        { id: "acme/checkout", label: "acme/checkout", description: "", private: true },
        { id: "acme/site", label: "acme/site", description: "", private: false },
      ],
      subscribe: async (input: { resourceId: string; deliveryUrl: string; secret: string }) => {
        calls.subscribed.push(input);
        return { subscriptionId: "hook_1" };
      },
      unsubscribe: async (input: { resourceId: string; subscriptionId: string }) => {
        calls.unsubscribed.push({
          resourceId: input.resourceId,
          subscriptionId: input.subscriptionId,
        });
      },
    };
  }

  let calls: StubCalls;

  beforeEach(async () => {
    await harness.close();
    // The connector is only usable when the deployment has credentials for it,
    // which is a rule worth booting with rather than around.
    harness = await createHarness({
      scopes: ["events:write", "events:read", "integrations:read", "integrations:write"],
      // The connector's own OAuth App, not the sign-in one — they cannot be
      // the same app, so they are not the same variables.
      env: {
        GITHUB_CONNECTOR_CLIENT_ID: "client-id",
        GITHUB_CONNECTOR_CLIENT_SECRET: "client-secret",
      },
    });

    calls = { subscribed: [], unsubscribed: [] };
    harness.registerConnector(stubConnector(calls));
  });

  /** Walks legs 1 and 2, returning the integration the callback created. */
  async function authorize(token: string): Promise<string> {
    const start = await request(harness.app.getHttpServer())
      .post(`${BASE}/integrations/oauth/github/authorize`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(start.body.data.grantSummary).toContain("repo");
    expect(start.body.data.grantSummary).toContain("admin:repo_hook");

    const state = new URL(start.body.data.url).searchParams.get("state");
    expect(state).toBeTruthy();

    const callback = await request(harness.app.getHttpServer())
      .get(`${BASE}/integrations/oauth/github/callback`)
      .query({ code: "auth-code", state })
      .expect(302);

    const landing = new URL(String(callback.headers["location"]));
    const id = landing.searchParams.get("connect");
    expect(id).toBeTruthy();

    return id!;
  }

  it("refuses a second use of the same authorization state", async () => {
    const token = await tokenFor("admin");
    const start = await request(harness.app.getHttpServer())
      .post(`${BASE}/integrations/oauth/github/authorize`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    const state = new URL(start.body.data.url).searchParams.get("state");
    expect(state).toBeTruthy();

    await request(harness.app.getHttpServer())
      .get(`${BASE}/integrations/oauth/github/callback`)
      .query({ code: "auth-code", state })
      .expect(302);

    const replay = await request(harness.app.getHttpServer())
      .get(`${BASE}/integrations/oauth/github/callback`)
      .query({ code: "auth-code-2", state })
      .expect(302);

    expect(String(replay.headers["location"])).toContain("connect_error=invalid_request");
  });

  it("authorizes, then waits: nothing is connected until a resource is chosen", async () => {
    const token = await tokenFor("admin");
    const id = await authorize(token);

    const integration = await request(harness.app.getHttpServer())
      .get(`${BASE}/integrations/${id}`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    // Access granted, nothing chosen to read from, so nothing is delivering.
    expect(integration.body.data.state).toBe("disconnected");
    expect(integration.body.data.externalId).toBeNull();
    expect(calls.subscribed).toHaveLength(0);
  });

  it("registers the webhook when a resource is chosen, and only then connects", async () => {
    const token = await tokenFor("admin");
    const id = await authorize(token);

    const resources = await request(harness.app.getHttpServer())
      .get(`${BASE}/integrations/${id}/resources`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(resources.body.data.map((r: { id: string }) => r.id)).toContain("acme/checkout");

    const connected = await request(harness.app.getHttpServer())
      .post(`${BASE}/integrations/${id}/resource`)
      .set("Authorization", `Bearer ${token}`)
      .send({ resource: "acme/checkout" })
      .expect(200);

    expect(connected.body.data.state).toBe("connected");
    expect(connected.body.data.externalId).toBe("acme/checkout");
    expect(connected.body.data.settings.repository).toBe("acme/checkout");

    expect(calls.subscribed).toHaveLength(1);
    // The provider is told where to deliver and what to sign with, and the URL
    // is the integration's own — not a shared one.
    expect(calls.subscribed[0]!.deliveryUrl).toContain("/webhooks/github/");
    expect(calls.subscribed[0]!.secret.length).toBeGreaterThan(20);
  });

  it("removes the provider webhook on disconnect, rather than only flipping a column", async () => {
    const token = await tokenFor("admin");
    const id = await authorize(token);

    await request(harness.app.getHttpServer())
      .post(`${BASE}/integrations/${id}/resource`)
      .set("Authorization", `Bearer ${token}`)
      .send({ resource: "acme/checkout" })
      .expect(200);

    await request(harness.app.getHttpServer())
      .post(`${BASE}/integrations/${id}/disconnect`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    // Ingestion never reads the integration row, so without this the provider
    // would keep delivering into an integration that reads as disconnected.
    expect(calls.unsubscribed).toEqual([{ resourceId: "acme/checkout", subscriptionId: "hook_1" }]);

    // Reconnecting subscribes again, with a freshly minted secret.
    await request(harness.app.getHttpServer())
      .post(`${BASE}/integrations/${id}/connect`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(calls.subscribed).toHaveLength(2);
    expect(calls.subscribed[1]!.secret).not.toBe(calls.subscribed[0]!.secret);
  });

  it("removes the provider webhook when the integration is deleted", async () => {
    const token = await tokenFor("admin");
    const id = await authorize(token);

    await request(harness.app.getHttpServer())
      .post(`${BASE}/integrations/${id}/resource`)
      .set("Authorization", `Bearer ${token}`)
      .send({ resource: "acme/checkout" })
      .expect(200);

    await request(harness.app.getHttpServer())
      .delete(`${BASE}/integrations/${id}`)
      .set("Authorization", `Bearer ${token}`)
      .expect(204);

    // Unsubscribed *before* the row went: once it is deleted there is no stored
    // subscription id left to remove one with, and the webhook would outlive
    // everything that knows about it.
    expect(calls.unsubscribed).toEqual([{ resourceId: "acme/checkout", subscriptionId: "hook_1" }]);

    await request(harness.app.getHttpServer())
      .get(`${BASE}/integrations/${id}`)
      .set("Authorization", `Bearer ${token}`)
      .expect(404);
  });

  it("provisions a process for the connected repository, idempotently", async () => {
    const token = await tokenFor("admin");
    const id = await authorize(token);

    async function connectTo(resource: string) {
      await request(harness.app.getHttpServer())
        .post(`${BASE}/integrations/${id}/resource`)
        .set("Authorization", `Bearer ${token}`)
        .send({ resource })
        .expect(200);
    }

    await connectTo("acme/checkout");

    const processes = await request(harness.app.getHttpServer())
      .get(`${BASE}/processes`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    const provisioned = (processes.body.data as Array<{ slug: string; name?: string }>).filter(
      (process) => process.slug === "github-acme-checkout-ci",
    );

    // The repository is now a process the console can show and detection can
    // configure — neither was true before it was connected.
    expect(provisioned).toHaveLength(1);

    // Reconnecting the same repository converges rather than duplicating.
    await connectTo("acme/checkout");

    const again = await request(harness.app.getHttpServer())
      .get(`${BASE}/processes`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(
      (again.body.data as Array<{ slug: string }>).filter(
        (process) => process.slug === "github-acme-checkout-ci",
      ),
    ).toHaveLength(1);
  });

  it("refuses a tampered state, and one that has expired", async () => {
    const token = await tokenFor("admin");

    const start = await request(harness.app.getHttpServer())
      .post(`${BASE}/integrations/oauth/github/authorize`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    const state = new URL(start.body.data.url).searchParams.get("state")!;

    // A real mutation of the ciphertext, not an appended character: base64url
    // decoding drops an orphan trailing character, so `state + "x"` decodes to
    // the same bytes and would pass while proving nothing.
    const parts = state.split(".");
    const ciphertext = parts[3]!;
    parts[3] = (ciphertext[0] === "A" ? "B" : "A") + ciphertext.slice(1);

    // Authenticated encryption: a changed state fails to open rather than
    // opening into something the caller chose. The browser is sent home with a
    // reason rather than shown a JSON error on the API host — every exit from
    // this route is a redirect, faults included.
    const tampered = await request(harness.app.getHttpServer())
      .get(`${BASE}/integrations/oauth/github/callback`)
      .query({ code: "auth-code", state: parts.join(".") })
      .expect(302);

    expect(new URL(String(tampered.headers["location"])).searchParams.get("connect_error")).toBe(
      "invalid_request",
    );

    // And an untampered state is still refused once it has aged out.
    harness.advanceClock(11 * 60 * 1000);

    const expired = await request(harness.app.getHttpServer())
      .get(`${BASE}/integrations/oauth/github/callback`)
      .query({ code: "auth-code", state })
      .expect(302);

    expect(new URL(String(expired.headers["location"])).searchParams.get("connect_error")).toBe(
      "invalid_request",
    );

    // Nothing was created by either attempt.
    const integrations = await request(harness.app.getHttpServer())
      .get(`${BASE}/integrations`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(integrations.body.data).toHaveLength(0);
  });

  it("sends a declining operator home with a reason, not an error page", async () => {
    const declined = await request(harness.app.getHttpServer())
      .get(`${BASE}/integrations/oauth/github/callback`)
      .query({ error: "access_denied" })
      .expect(302);

    const landing = new URL(String(declined.headers["location"]));
    expect(landing.pathname).toBe("/integrations");
    expect(landing.searchParams.get("connect_error")).toBe("provider_declined");
  });

  it("refuses to let an operator edit the settings the connection manages", async () => {
    const token = await tokenFor("admin");
    const id = await authorize(token);

    await request(harness.app.getHttpServer())
      .post(`${BASE}/integrations/${id}/resource`)
      .set("Authorization", `Bearer ${token}`)
      .send({ resource: "acme/checkout" })
      .expect(200);

    // Editing this would orphan the webhook: InsideMap could no longer name the
    // subscription it has to remove.
    await request(harness.app.getHttpServer())
      .patch(`${BASE}/integrations/${id}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ settings: { repository: "acme/checkout", subscriptionId: "hook_999" } })
      .expect(400);

    // A patch that leaves them alone still works.
    await request(harness.app.getHttpServer())
      .patch(`${BASE}/integrations/${id}`)
      .set("Authorization", `Bearer ${token}`)
      .send({
        settings: { repository: "acme/checkout", subscriptionId: "hook_1", team: "platform" },
      })
      .expect(200);
  });

  it("refuses a caller without permission to manage integrations", async () => {
    const token = await tokenFor("viewer");

    await request(harness.app.getHttpServer())
      .post(`${BASE}/integrations/oauth/github/authorize`)
      .set("Authorization", `Bearer ${token}`)
      .expect(403);
  });

  it("creates nothing when the provider refuses the code", async () => {
    harness.registerConnector({
      ...stubConnector(calls),
      exchange: async () => {
        throw new Error("bad_verification_code");
      },
    });

    const token = await tokenFor("admin");

    const start = await request(harness.app.getHttpServer())
      .post(`${BASE}/integrations/oauth/github/authorize`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    const state = new URL(start.body.data.url).searchParams.get("state");

    const callback = await request(harness.app.getHttpServer())
      .get(`${BASE}/integrations/oauth/github/callback`)
      .query({ code: "auth-code", state })
      .expect(302);

    expect(
      new URL(String(callback.headers["location"])).searchParams.get("connect_error"),
    ).toBe("exchange_failed");

    // The row is written after the exchange, never before, so a refusal leaves
    // nothing half-connected behind.
    const list = await request(harness.app.getHttpServer())
      .get(`${BASE}/integrations`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(list.body.data).toHaveLength(0);
  });

  it("stays disconnected when the provider will not register the webhook", async () => {
    const token = await tokenFor("admin");
    const id = await authorize(token);

    harness.registerConnector({
      ...stubConnector(calls),
      subscribe: async () => {
        // What the real connector raises for GitHub's 422, which is the common
        // refusal: a hook for this URL already exists on the repository.
        throw new ConnectorError("GitHub already has a webhook for this repository.", 422);
      },
    });

    await request(harness.app.getHttpServer())
      .post(`${BASE}/integrations/${id}/resource`)
      .set("Authorization", `Bearer ${token}`)
      .send({ resource: "acme/checkout" })
      .expect(400);

    const after = await request(harness.app.getHttpServer())
      .get(`${BASE}/integrations/${id}`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    // The webhook is registered before the state moves, so a provider failure
    // leaves an integration that honestly reports it is not receiving anything.
    expect(after.body.data.state).toBe("disconnected");
    expect(after.body.data.externalId).toBeNull();
  });

  /**
   * The whole thing, once, with nothing faked but GitHub itself.
   *
   * The stub records the delivery URL and signing secret it was handed, so the
   * delivery below is sent to the endpoint the flow actually registered and
   * signed with the secret it actually minted — which is the only way to prove
   * the two halves agree.
   */
  it("authorizes, connects, receives, disconnects and reconnects", async () => {
    const token = await tokenFor("admin");
    const id = await authorize(token);

    await request(harness.app.getHttpServer())
      .post(`${BASE}/integrations/${id}/resource`)
      .set("Authorization", `Bearer ${token}`)
      .send({ resource: "acme/checkout" })
      .expect(200);

    const registration = calls.subscribed[0]!;

    /** A GitHub delivery, signed the way GitHub signs. */
    function deliver(secret: string) {
      const body = JSON.stringify({ repository: { full_name: "acme/checkout" }, after: "abc123" });
      const digest = createHmac("sha256", secret).update(Buffer.from(body, "utf8")).digest("hex");

      return request(harness.app.getHttpServer())
        .post(new URL(registration.deliveryUrl).pathname)
        .set("Content-Type", "application/json")
        .set("X-GitHub-Event", "push")
        .set("X-GitHub-Delivery", `delivery-${Math.random().toString(36).slice(2)}`)
        .set("X-Hub-Signature-256", `sha256=${digest}`)
        .send(body);
    }

    await deliver(registration.secret).expect(202);

    const receiving = await request(harness.app.getHttpServer())
      .get(`${BASE}/integrations/${id}`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(receiving.body.data.state).toBe("connected");
    expect(receiving.body.data.lastEventAt).toBeGreaterThan(0);
    expect(receiving.body.data.eventsProcessed24h).toBe(1);
    // Something has arrived, so health is now a measurement rather than a shrug.
    expect(receiving.body.data.health).not.toBe("unknown");

    await request(harness.app.getHttpServer())
      .post(`${BASE}/integrations/${id}/disconnect`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    const refused = await deliver(registration.secret).expect(403);
    expect(refused.body.error.code).toBe("integration_disconnected");

    await request(harness.app.getHttpServer())
      .post(`${BASE}/integrations/${id}/connect`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    // Reconnecting re-registers at the provider with a freshly rotated secret,
    // so the delivery has to be signed with the new one.
    const reregistered = calls.subscribed[calls.subscribed.length - 1]!;
    await deliver(reregistered.secret).expect(202);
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

/**
 * The catalogue may not advertise what the pipeline cannot receive.
 *
 * Five vendors shipped for a long time with no adapter: connecting one minted a
 * webhook URL that answered `unsupported_source` on every delivery, forever.
 * Availability is now derived from the adapter registry, so these assert the
 * invariant itself rather than a hand-kept list that could drift again.
 */
/**
 * Delivery metrics, past the page size.
 *
 * These figures were computed by paging the newest 1,000 events and tallying
 * them in memory, so any tenant delivering more than that in a day was shown
 * numbers derived from an arbitrary slice — and quietly, since nothing said the
 * count was partial. The busiest integrations were the ones reported wrongly.
 */
describe("delivery metrics at volume", () => {
  it("counts every delivery in the window, not the first page of them", async () => {
    harness.seedIntegration({ id: "int_busy", vendor: "stripe", lastEventAt: null });

    // Comfortably past the old 1,000-event ceiling, and with a failure ratio
    // that a truncated tally would get wrong in a way a wider limit would hide.
    await harness.seedEvents({ count: 1_200, source: "stripe", lagMs: 2_000 });
    await harness.seedEvents({ count: 300, source: "stripe", outcome: "failure", lagMs: 2_000 });

    const token = await tokenFor("admin");

    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/integrations/int_busy`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(response.body.data.eventsProcessed24h).toBe(1_500);
    expect(response.body.data.errorRatePct).toBe(0);
    expect(response.body.data.businessFailures24h).toBe(300);
    expect(response.body.data.ingestLagSeconds).toBeCloseTo(2, 5);
  });

  it("counts only the asking organization's deliveries", async () => {
    harness.seedIntegration({ id: "int_mine", vendor: "stripe", lastEventAt: null });
    await harness.addTenant("org_other");

    await harness.seedEvents({ count: 40, source: "stripe" });
    await harness.seedEvents({ count: 900, source: "stripe", organizationId: "org_other" });

    const token = await tokenFor("admin");

    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/integrations/int_mine`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(response.body.data.eventsProcessed24h).toBe(40);
  });

  it("attributes deliveries to the vendor that sent them", async () => {
    harness.seedIntegration({ id: "int_stripe", vendor: "stripe", lastEventAt: null });
    harness.seedIntegration({ id: "int_gh", vendor: "github", lastEventAt: null });

    await harness.seedEvents({ count: 7, source: "stripe" });
    await harness.seedEvents({ count: 3, source: "github" });

    const token = await tokenFor("admin");

    const list = await request(harness.app.getHttpServer())
      .get(`${BASE}/integrations`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    const counts = Object.fromEntries(
      (list.body.data as Array<{ vendor: string; eventsProcessed24h: number }>).map((entry) => [
        entry.vendor,
        entry.eventsProcessed24h,
      ]),
    );

    expect(counts["stripe"]).toBe(7);
    expect(counts["github"]).toBe(3);
  });
});

describe("catalogue availability", () => {
  async function catalogue(token: string) {
    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/integrations/catalogue`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    return response.body.data as Array<{
      vendor: string;
      available: boolean;
      unavailableReason: string | null;
      docs: { setup: string[]; events: string; stores: string; limits?: string };
    }>;
  }

  it("marks a vendor available only when an adapter can normalize it", async () => {
    const token = await tokenFor("admin");
    const entries = await catalogue(token);

    const available = entries.filter((entry) => entry.available).map((entry) => entry.vendor);
    const unavailable = entries.filter((entry) => !entry.available).map((entry) => entry.vendor);

    // Adapter plus, for OAuth/connection, a ConnectorProvider in app.module.ts.
    expect(available.sort()).toEqual([
      "generic",
      "github",
      "openllmetry",
      "otel",
      "postgres",
      "slack",
      "stripe",
    ]);
    expect(unavailable.sort()).toEqual([
      "google-workspace",
      "jira",
      "microsoft-teams",
      "notion",
    ]);

    // And every unavailable one says why, rather than simply failing later.
    for (const entry of entries.filter((candidate) => !candidate.available)) {
      expect(entry.unavailableReason).toBeTruthy();
    }
  });

  it("returns operator docs for every catalogue vendor", async () => {
    const token = await tokenFor("admin");
    const entries = await catalogue(token);

    expect(entries).toHaveLength(11);
    for (const entry of entries) {
      expect(entry.docs.setup.length).toBeGreaterThanOrEqual(1);
      expect(entry.docs.events.length).toBeGreaterThan(0);
      expect(entry.docs.stores.length).toBeGreaterThan(0);
    }
  });

  it("refuses to connect a vendor the pipeline cannot receive from", async () => {
    const token = await tokenFor("admin");

    const refused = await request(harness.app.getHttpServer())
      .post(`${BASE}/integrations`)
      .set("Authorization", `Bearer ${token}`)
      .send({ vendor: "jira" })
      .expect(400);

    expect(refused.body.error.detail).toContain("never receives anything");

    const slack = await request(harness.app.getHttpServer())
      .post(`${BASE}/integrations`)
      .set("Authorization", `Bearer ${token}`)
      .send({ vendor: "slack" })
      .expect(400);

    expect(slack.body.error.detail).toContain("handover URL");

    // Nothing was created on the way to refusing.
    const list = await request(harness.app.getHttpServer())
      .get(`${BASE}/integrations`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(list.body.data).toHaveLength(0);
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

  it("does not mark the card Critical for a signed invoice.payment_failed", async () => {
    const token = await tokenFor("admin");
    const created = (await connect(token).expect(201)).body.data;
    const { webhookUrl, signingSecret, integration } = created;

    const body = {
      id: "evt_invoice_failed_1",
      type: "invoice.payment_failed",
      created: Math.floor(Date.now() / 1000),
      data: { object: { id: "in_1", object: "invoice", status: "open" } },
    };
    const raw = Buffer.from(JSON.stringify(body), "utf8");
    const signature = signatures.sign(signingSecret, raw, Date.now());
    const handle = webhookUrl.split("/").pop() as string;

    await request(harness.app.getHttpServer())
      .post(`${BASE}/webhooks/stripe/${handle}`)
      .set("Content-Type", "application/json")
      .set("stripe-signature", signature)
      .send(JSON.stringify(body))
      .expect(202);

    const viewed = await request(harness.app.getHttpServer())
      .get(`${BASE}/integrations/${integration.id}`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(viewed.body.data.health).not.toBe("critical");
    expect(viewed.body.data.errorRatePct).toBe(0);
    expect(viewed.body.data.businessFailures24h).toBe(1);
    expect(viewed.body.data.eventsProcessed24h).toBe(1);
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

describe("connector platform", () => {
  it("advertises how each catalogue entry is connected", async () => {
    const token = await tokenFor("admin");
    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/integrations/catalogue`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    const entries = response.body.data as Array<{ vendor: string; authMode: string }>;
    expect(entries.find((entry) => entry.vendor === "stripe")?.authMode).toBe("webhook_handover");
    expect(entries.find((entry) => entry.vendor === "github")?.authMode).toBe("oauth");
    expect(entries.find((entry) => entry.vendor === "postgres")?.authMode).toBe("connection");
  });

  it("probes a PostgreSQL connection without storing it, and refuses metadata hosts", async () => {
    const token = await tokenFor("admin");

    const refused = await request(harness.app.getHttpServer())
      .post(`${BASE}/integrations/connection/probe`)
      .set("Authorization", `Bearer ${token}`)
      .send({
        vendor: "postgres",
        connection: {
          host: "169.254.169.254",
          port: 5432,
          database: "ops",
          user: "reader",
          password: "not-a-real-password",
          ssl: "require",
        },
      })
      .expect(400);

    expect(refused.body.error.detail).toMatch(/reachable|connect/i);

    const list = await request(harness.app.getHttpServer())
      .get(`${BASE}/integrations`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(
      (list.body.data as Array<{ vendor: string }>).some((row) => row.vendor === "postgres"),
    ).toBe(false);
  });

  it("refuses to create a PostgreSQL integration without a connection form", async () => {
    const token = await tokenFor("admin");

    const refused = await request(harness.app.getHttpServer())
      .post(`${BASE}/integrations`)
      .set("Authorization", `Bearer ${token}`)
      .send({ vendor: "postgres" })
      .expect(400);

    expect(JSON.stringify(refused.body)).not.toMatch(/password|secret/i);
  });

  it("refuses to sync a webhook-only connector rather than faking success", async () => {
    const token = await tokenFor("admin");
    const created = (
      await request(harness.app.getHttpServer())
        .post(`${BASE}/integrations`)
        .set("Authorization", `Bearer ${token}`)
        .send({ vendor: "stripe" })
        .expect(201)
    ).body.data.integration as { id: string; capabilities: { sync: boolean } };

    expect(created.capabilities.sync).toBe(false);

    const refused = await request(harness.app.getHttpServer())
      .post(`${BASE}/integrations/${created.id}/sync`)
      .set("Authorization", `Bearer ${token}`)
      .expect(400);

    expect(refused.body.error.code).toBe("validation_failed");
  });
});

describe("connecting Slack by authorization", () => {
  interface SlackStubCalls {
    joined: Array<{ resourceId: string; deliveryUrl: string; secret: string }>;
  }

  function stubSlack(calls: SlackStubCalls) {
    return {
      vendor: "slack",
      label: "Slack",
      authMode: "oauth" as const,
      registersDeliveryUrl: false,
      authorizeUrl: (input: { state: string; redirectUri: string; scopes: string }) =>
        `https://slack.test/oauth?state=${encodeURIComponent(input.state)}` +
        `&scope=${encodeURIComponent(input.scopes)}` +
        `&redirect_uri=${encodeURIComponent(input.redirectUri)}`,
      exchange: async () => ({
        accessToken: "xoxb_stub_token",
        refreshToken: null,
        expiresAt: null,
        scopes: ["channels:read", "channels:history"],
        externalId: "TWORK",
        accountLabel: "Acme",
      }),
      listResources: async () => [
        { id: "C1", label: "#ops", description: "", private: false, type: "channel" },
      ],
      subscribe: async (input: { resourceId: string; deliveryUrl: string; secret: string }) => {
        calls.joined.push(input);
        return { subscriptionId: input.resourceId };
      },
    };
  }

  let calls: SlackStubCalls;

  beforeEach(async () => {
    await harness.close();
    harness = await createHarness({
      scopes: ["events:write", "events:read", "integrations:read", "integrations:write"],
      env: {
        SLACK_CONNECTOR_CLIENT_ID: "slack-client-id",
        SLACK_CONNECTOR_CLIENT_SECRET: "slack-client-secret",
      },
    });
    calls = { joined: [] };
    harness.registerConnector(stubSlack(calls));
  });

  async function authorizeSlack(token: string): Promise<string> {
    const start = await request(harness.app.getHttpServer())
      .post(`${BASE}/integrations/oauth/slack/authorize`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    const state = new URL(start.body.data.url).searchParams.get("state");
    expect(state).toBeTruthy();

    const callback = await request(harness.app.getHttpServer())
      .get(`${BASE}/integrations/oauth/slack/callback`)
      .query({ code: "auth-code", state })
      .expect(302);

    const landing = new URL(String(callback.headers["location"]));
    const id = landing.searchParams.get("connect");
    expect(id).toBeTruthy();
    return id!;
  }

  it("stores the workspace id at authorize, then joins a channel without a per-integration URL", async () => {
    const token = await tokenFor("admin");
    const id = await authorizeSlack(token);

    const pending = await request(harness.app.getHttpServer())
      .get(`${BASE}/integrations/${id}`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(pending.body.data.state).toBe("disconnected");
    expect(pending.body.data.externalId).toBe("TWORK");
    expect(JSON.stringify(pending.body)).not.toContain("xoxb_stub_token");

    const resources = await request(harness.app.getHttpServer())
      .get(`${BASE}/integrations/${id}/resources`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);
    expect(resources.body.data.map((item: { id: string }) => item.id)).toContain("C1");

    const connected = await request(harness.app.getHttpServer())
      .post(`${BASE}/integrations/${id}/resource`)
      .set("Authorization", `Bearer ${token}`)
      .send({ resource: "C1" })
      .expect(200);

    expect(connected.body.data.state).toBe("connected");
    expect(connected.body.data.externalId).toBe("TWORK");
    expect(connected.body.data.settings.repository).toBeUndefined();
    expect(connected.body.data.settings.subscriptionId).toBe("C1");
    expect(calls.joined).toHaveLength(1);
    expect(calls.joined[0]!.deliveryUrl).toBe("");
    expect(calls.joined[0]!.secret).toBe("");
    expect(JSON.stringify(connected.body)).not.toContain("xoxb_stub_token");
  });
});
