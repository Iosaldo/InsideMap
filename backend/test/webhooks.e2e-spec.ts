import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createHarness, type Harness } from "./harness";
import { WebhookSignatureService } from "../src/modules/auth/webhook-signature.service";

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
