import { Logger } from "@nestjs/common";
import { createHmac } from "node:crypto";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createHarness, type Harness } from "./harness";
import { WebhookSignatureService } from "../src/modules/auth/webhook-signature.service";
import {
  INTEGRATION_CREDENTIAL_REPOSITORY,
  type IntegrationCredentialRepository,
} from "../src/ports";

/**
 * Webhook ingestion, end to end.
 *
 * These go through the real Express JSON parser, so they also prove the raw body
 * is preserved verbatim — signature verification against a re-serialised body
 * would pass these tests only by accident.
 */

const BASE = "/api/v1";
const signatures = new WebhookSignatureService();

let harness: Harness;

beforeEach(async () => {
  harness = await createHarness();
});

afterEach(async () => {
  await harness.close();
});

function stripeBody(overrides: Record<string, unknown> = {}) {
  return {
    id: `evt_${Math.random().toString(36).slice(2, 10)}`,
    type: "payment_intent.payment_failed",
    created: Math.floor(Date.now() / 1000),
    data: { object: { id: "pi_1", object: "payment_intent", status: "requires_payment_method" } },
    ...overrides,
  };
}

function serialise(body: unknown): { raw: Buffer; text: string } {
  const text = JSON.stringify(body);
  return { raw: Buffer.from(text, "utf8"), text };
}

/**
 * Serialises once and both signs and sends that exact string.
 *
 * Superagent JSON-serialises a Buffer body, so sending a Buffer would transmit
 * `{"type":"Buffer","data":[…]}` rather than the bytes that were signed. A
 * string with an explicit JSON content type is passed through verbatim, which is
 * the whole point: the signature must cover what actually arrives.
 */
function send(source: string, body: unknown, signature: string, header = "stripe-signature") {
  return request(harness.app.getHttpServer())
    .post(`${BASE}/webhooks/${source}/${harness.integrationHandle}`)
    .set("Content-Type", "application/json")
    .set(header, signature)
    .send(JSON.stringify(body));
}

describe("provider webhooks", () => {
  it("accepts a correctly signed Stripe delivery and normalizes it", async () => {
    const body = stripeBody();
    const { raw } = serialise(body);
    const signature = signatures.sign(harness.webhookSecret, raw, Date.now());

    const response = await send("stripe", body, signature).expect(202);

    expect(response.body.data.duplicate).toBe(false);
    // `payment_intent.payment_failed` maps to the `payment_intent` process.
    expect(response.body.data.processId).toBe("payment_intent");
  });

  it("rejects a delivery whose body was altered after signing", async () => {
    const body = stripeBody();
    const { raw } = serialise(body);
    const signature = signatures.sign(harness.webhookSecret, raw, Date.now());

    const response = await send("stripe", { ...body, injected: "value" }, signature).expect(401);

    expect(response.body.error.code).toBe("invalid_signature");
    expect(response.body.error.detail).toBe("signature_mismatch");
  });

  it("rejects a replayed delivery outside the tolerance window", async () => {
    const body = stripeBody();
    const { raw } = serialise(body);
    const stale = signatures.sign(harness.webhookSecret, raw, Date.now() - 3_600_000);

    const response = await send("stripe", body, stale).expect(401);
    expect(response.body.error.detail).toBe("timestamp_out_of_tolerance");
  });

  it("rejects a delivery signed with the wrong secret", async () => {
    const body = stripeBody();
    const { raw } = serialise(body);
    const signature = signatures.sign("wrong_secret", raw, Date.now());

    await send("stripe", body, signature).expect(401);
  });

  it("rejects a delivery with no signature at all", async () => {
    const body = stripeBody();
    const response = await request(harness.app.getHttpServer())
      .post(`${BASE}/webhooks/stripe/${harness.integrationHandle}`)
      .set("Content-Type", "application/json")
      .send(JSON.stringify(body))
      .expect(401);

    expect(response.body.error.detail).toBe("missing_signature");
  });

  it("treats an unknown integration handle exactly like a bad signature", async () => {
    const body = stripeBody();
    const { raw, text } = serialise(body);
    const signature = signatures.sign(harness.webhookSecret, raw, Date.now());

    const response = await request(harness.app.getHttpServer())
      .post(`${BASE}/webhooks/stripe/deadbeefdead`)
      .set("Content-Type", "application/json")
      .set("stripe-signature", signature)
      .send(text)
      .expect(401);

    // No hint about whether the handle exists.
    expect(response.body.error.code).toBe("invalid_signature");
  });

  it("absorbs a redelivered webhook without a second effect", async () => {
    const body = stripeBody();
    const { raw } = serialise(body);
    const signature = signatures.sign(harness.webhookSecret, raw, Date.now());

    const first = await send("stripe", body, signature).expect(202);
    const second = await send("stripe", body, signature).expect(202);

    expect(first.body.data.duplicate).toBe(false);
    expect(second.body.data.duplicate).toBe(true);
    expect(second.body.data.eventId).toBe(first.body.data.eventId);

    expect(await harness.drain()).toBe(1);
  });

  it("rejects an unsupported source", async () => {
    const body = { anything: true };
    const { raw, text } = serialise(body);
    const signature = signatures.sign(harness.webhookSecret, raw, Date.now());

    const response = await request(harness.app.getHttpServer())
      .post(`${BASE}/webhooks/salesforce/${harness.integrationHandle}`)
      .set("Content-Type", "application/json")
      .set("x-insightos-signature", signature)
      .send(text)
      .expect(400);

    expect(response.body.error.code).toBe("unsupported_source");
  });
});

/**
 * The integration lifecycle, enforced at ingestion.
 *
 * The webhook guard authenticates against the ApiKey, which for a long time
 * meant `POST /integrations/:id/disconnect` moved a column while the provider
 * kept delivering and the platform kept accepting. These pin the fix: the
 * credential is only half the question, and the other half is whether the
 * integration it belongs to is currently willing to receive anything.
 */
describe("integration lifecycle at ingestion", () => {
  /** A signed Stripe delivery through the harness's primary credential. */
  function deliver() {
    const body = stripeBody();
    const { raw } = serialise(body);
    return send("stripe", body, signatures.sign(harness.webhookSecret, raw, Date.now()));
  }

  async function tokenFor(role: string): Promise<string> {
    const person = await harness.createUser({ role });
    const session = await harness.signIn(person.email, person.password);
    return session.accessToken;
  }

  function lifecycle(id: string, action: "connect" | "disconnect", token: string) {
    return request(harness.app.getHttpServer())
      .post(`${BASE}/integrations/${id}/${action}`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);
  }

  it("accepts, refuses once disconnected, and accepts again after reconnecting", async () => {
    // Seeded against `key_primary`, the credential `deliver()` signs with.
    harness.seedIntegration({ id: "int_life", vendor: "stripe" });
    const token = await tokenFor("admin");

    await deliver().expect(202);

    await lifecycle("int_life", "disconnect", token);

    const refused = await deliver().expect(403);
    // Distinct from an authentication failure on purpose: the signature was
    // valid, so reporting 401 would send a provider hunting for a credential
    // problem that does not exist.
    expect(refused.body.error.code).toBe("integration_disconnected");

    await lifecycle("int_life", "connect", token);

    await deliver().expect(202);
  });

  it("still accepts a credential that belongs to no integration", async () => {
    // First-party keys have no lifecycle to enforce. Without this the change
    // would have broken every non-integration ingestion path.
    await deliver().expect(202);
  });

  it("keeps accepting while an integration is degraded or erroring", async () => {
    // These describe observed health, not an operator's decision. Refusing them
    // would leave an integration in `error` with no way to deliver its way out.
    harness.seedIntegration({ id: "int_err", vendor: "stripe", state: "error" });

    await deliver().expect(202);
  });
});

/**
 * `lastEventAt` — the field that separates "never wired up" from "stopped
 * delivering". Nothing wrote it until this milestone, so every integration
 * reported `unknown` health forever.
 */
describe("recording deliveries against an integration", () => {
  async function readIntegration(id: string) {
    const person = await harness.createUser({ role: "admin" });
    const session = await harness.signIn(person.email, person.password);

    const response = await request(harness.app.getHttpServer())
      .get(`${BASE}/integrations/${id}`)
      .set("Authorization", `Bearer ${session.accessToken}`)
      .expect(200);

    return response.body.data as { lastEventAt: number | null; health: string };
  }

  function signedDelivery(timestamp = Date.now()) {
    const body = stripeBody({ created: Math.floor(timestamp / 1000) });
    const { raw } = serialise(body);
    return send("stripe", body, signatures.sign(harness.webhookSecret, raw, Date.now()));
  }

  it("records a valid delivery, and reports health rather than unknown afterwards", async () => {
    harness.seedIntegration({ id: "int_mark", vendor: "stripe", lastEventAt: null });

    expect((await readIntegration("int_mark")).lastEventAt).toBeNull();
    // Nothing has ever arrived, so nothing is known — not "healthy".
    expect((await readIntegration("int_mark")).health).toBe("unknown");

    await signedDelivery().expect(202);

    const after = await readIntegration("int_mark");
    expect(after.lastEventAt).toBeGreaterThan(0);
    expect(after.health).not.toBe("unknown");
  });

  it("does not record a delivery whose signature failed", async () => {
    harness.seedIntegration({ id: "int_bad_sig", vendor: "stripe", lastEventAt: null });

    await send("stripe", stripeBody(), "t=1,v1=deadbeef").expect(401);

    expect((await readIntegration("int_bad_sig")).lastEventAt).toBeNull();
  });

  it("does not record a delivery to a disconnected integration", async () => {
    harness.seedIntegration({
      id: "int_off_mark",
      vendor: "stripe",
      state: "disconnected",
      lastEventAt: null,
    });

    await signedDelivery().expect(403);

    expect((await readIntegration("int_off_mark")).lastEventAt).toBeNull();
  });

  it("does not move the mark backwards for an out-of-order delivery", async () => {
    harness.seedIntegration({ id: "int_order", vendor: "stripe", lastEventAt: null });

    const newer = Date.now();
    await signedDelivery(newer).expect(202);
    const afterNewer = await readIntegration("int_order");

    // An event reported an hour earlier, arriving now. It is a real event, but
    // it must not make the integration look staler than it already proved to be.
    await signedDelivery(newer - 60 * 60 * 1000).expect(202);

    expect((await readIntegration("int_order")).lastEventAt).toBe(afterNewer.lastEventAt);
  });
});

/**
 * Nothing secret reaches the logs.
 *
 * An access log is the one place a credential outlives every other control:
 * it is copied to aggregators, kept longer than anything else, and read by
 * people who would never be given the secret directly. So this asserts the
 * absence rather than trusting the ingest path to keep being careful.
 */
describe("ingestion logging", () => {
  it("logs the delivery without the credential, the payload or the headers", async () => {
    const written: string[] = [];
    const logger = Logger.prototype as unknown as Record<string, unknown>;
    const original = logger["log"];

    logger["log"] = function capture(...args: unknown[]) {
      written.push(args.map((arg) => JSON.stringify(arg) ?? String(arg)).join(" "));
    };

    try {
      harness.seedIntegration({ id: "int_log", vendor: "stripe" });

      const body = stripeBody({ secretish: "sk_live_should_never_appear" });
      const { raw } = serialise(body);

      await send("stripe", body, signatures.sign(harness.webhookSecret, raw, Date.now())).expect(202);
    } finally {
      logger["log"] = original;
    }

    const combined = written.join("\n");

    // The line exists, and identifies the delivery by ids that are already ours.
    expect(combined).toContain("delivery accepted");
    expect(combined).toContain("int_log");

    // And carries none of the things that must never be logged.
    expect(combined).not.toContain(harness.webhookSecret);
    expect(combined).not.toContain(harness.apiKey);
    expect(combined).not.toContain("sk_live_should_never_appear");
    expect(combined).not.toContain("stripe-signature");
  });
});

/**
 * Path source must match the integration's vendor once the HMAC has verified.
 * Wrong adapter + valid signature is a 404, not a 401 — the secret was good.
 */
describe("source bound to vendor", () => {
  it("rejects a valid signature posted through a different adapter", async () => {
    harness.seedIntegration({ id: "int_bind", vendor: "stripe" });

    const body = stripeBody();
    const { raw } = serialise(body);
    const digest = createHmac("sha256", harness.webhookSecret).update(raw).digest("hex");

    const refused = await send("github", body, `sha256=${digest}`, "x-hub-signature-256").expect(
      404,
    );

    expect(refused.body.error.code).toBe("not_found");
  });

  it("still accepts the first-party envelope on a vendor integration", async () => {
    harness.seedIntegration({ id: "int_generic", vendor: "stripe" });

    const body = {
      source: "checkout",
      eventType: "checkout.completed",
      timestamp: Date.now(),
    };
    const { raw } = serialise(body);
    const signature = signatures.sign(harness.webhookSecret, raw, Date.now());

    await request(harness.app.getHttpServer())
      .post(`${BASE}/webhooks/generic/${harness.integrationHandle}`)
      .set("Content-Type", "application/json")
      .set("x-insightos-signature", signature)
      .send(JSON.stringify(body))
      .expect(202);
  });
});

/**
 * Rotation keeps the previous secret alive for a grace window so a provider
 * still signing with the old value is not dropped mid-switch.
 */
describe("webhook secret rotation", () => {
  async function rotate(secret: string, previousExpiresAt: number) {
    const credentials = harness.app.get<IntegrationCredentialRepository>(
      INTEGRATION_CREDENTIAL_REPOSITORY,
    );
    return credentials.rotateWebhookSecret(
      harness.organizationId,
      "int_rot",
      secret,
      previousExpiresAt,
    );
  }

  it("accepts both secrets during the grace, then only the new one", async () => {
    harness.seedIntegration({ id: "int_rot", vendor: "stripe" });

    const next = "whsec_rotated_secret";
    const prefix = await rotate(next, Date.now() + 24 * 60 * 60 * 1000);
    expect(prefix).toBe(harness.integrationHandle);

    const body = stripeBody();
    const { raw } = serialise(body);

    await send("stripe", body, signatures.sign(harness.webhookSecret, raw, Date.now())).expect(202);
    await send("stripe", body, signatures.sign(next, raw, Date.now())).expect(202);

    harness.advanceClock(25 * 60 * 60 * 1000);
    const later = Date.now() + 25 * 60 * 60 * 1000;

    await send("stripe", body, signatures.sign(harness.webhookSecret, raw, later)).expect(401);
    await send("stripe", body, signatures.sign(next, raw, later)).expect(202);
  });
});

const SLACK_SIGNING_SECRET = "slack_test_signing_secret_value";

describe("Slack Events API", () => {
  beforeEach(async () => {
    await harness.close();
    harness = await createHarness({
      scopes: ["events:write", "events:read", "signals:read", "signals:write"],
    });
  });

  function slackEvent(overrides: Record<string, unknown> = {}) {
    const nowSeconds = Math.floor(Date.now() / 1000);
    return {
      type: "event_callback",
      team_id: "TTEAM",
      api_app_id: "A1",
      event_id: `Ev${Math.random().toString(36).slice(2, 10)}`,
      event_time: nowSeconds,
      event: {
        type: "message",
        channel: "C123",
        ts: `${nowSeconds}.000001`,
        text: "do not store this",
        user: "U1",
      },
      ...overrides,
    };
  }

  function postSlack(body: unknown, at = Date.now(), secret = SLACK_SIGNING_SECRET) {
    const text = JSON.stringify(body);
    const raw = Buffer.from(text, "utf8");
    const signed = signatures.signSlack(secret, raw, at);
    return request(harness.app.getHttpServer())
      .post(`${BASE}/webhooks/slack`)
      .set("Content-Type", "application/json")
      .set("x-slack-signature", signed.signature)
      .set("x-slack-request-timestamp", signed.timestamp)
      .send(text);
  }

  it("echoes url_verification without storing an event", async () => {
    const response = await postSlack({
      type: "url_verification",
      challenge: "challenge-token",
      token: "deprecated",
    }).expect(200);

    expect(response.body).toEqual({ challenge: "challenge-token" });
    expect(response.body.data).toBeUndefined();
  });

  it("routes a signed event by team_id and redacts message text", async () => {
    harness.seedIntegration({
      id: "int_slack",
      vendor: "slack",
      externalId: "TTEAM",
      authType: "oauth",
    });

    const body = slackEvent();
    const accepted = await postSlack(body).expect(202);
    expect(accepted.body.data.duplicate).toBe(false);
    expect(accepted.body.data.processId).toBe("slack-c123");

    const events = await request(harness.app.getHttpServer())
      .get(`${BASE}/events`)
      .set("X-API-Key", harness.apiKey)
      .query({ sources: "slack" })
      .expect(200);

    const stored = events.body.data as Array<{ source: string; payload: Record<string, unknown> }>;
    expect(stored.length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(stored[0])).not.toContain("do not store this");
  });

  it("returns 404 for an unknown team after the signature verifies", async () => {
    const response = await postSlack(slackEvent({ team_id: "TUNKNOWN" })).expect(404);
    expect(response.body.error.code).toBe("not_found");
  });

  it("rejects a bad signature without revealing the team", async () => {
    harness.seedIntegration({
      id: "int_slack_sig",
      vendor: "slack",
      externalId: "TTEAM",
      authType: "oauth",
    });

    const response = await postSlack(slackEvent(), Date.now(), "wrong_slack_secret").expect(401);
    expect(response.body.error.code).toBe("invalid_signature");
  });
});
