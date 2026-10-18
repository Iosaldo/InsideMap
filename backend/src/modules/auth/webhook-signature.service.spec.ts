import { createHmac } from "node:crypto";

import { describe, expect, it } from "vitest";

import { WebhookSignatureService } from "./webhook-signature.service";

const service = new WebhookSignatureService();
const SECRET = "whsec_a_secret_value";
const NOW = Date.UTC(2026, 2, 1, 12, 0, 0);

function body(value: unknown): Buffer {
  return Buffer.from(JSON.stringify(value), "utf8");
}

describe("first-party signature scheme", () => {
  const raw = body({ eventType: "checkout.completed" });

  function verify(headers: Record<string, string | undefined>, now = NOW) {
    return service.verify({
      scheme: "insightos",
      secret: SECRET,
      rawBody: raw,
      headers,
      toleranceSeconds: 300,
      now,
    });
  }

  it("accepts a signature it produced", () => {
    const signature = service.sign(SECRET, raw, NOW);
    expect(verify({ "x-insightos-signature": signature }).ok).toBe(true);
  });

  it("rejects a body that changed after signing", () => {
    const signature = service.sign(SECRET, raw, NOW);
    const result = service.verify({
      scheme: "insightos",
      secret: SECRET,
      rawBody: body({ eventType: "checkout.completed", injected: true }),
      headers: { "x-insightos-signature": signature },
      toleranceSeconds: 300,
      now: NOW,
    });

    expect(result).toEqual({ ok: false, reason: "signature_mismatch" });
  });

  it("rejects a signature made with a different secret", () => {
    const signature = service.sign("another_secret", raw, NOW);
    expect(verify({ "x-insightos-signature": signature })).toEqual({
      ok: false,
      reason: "signature_mismatch",
    });
  });

  it("rejects a replayed delivery once it falls outside the tolerance", () => {
    const signature = service.sign(SECRET, raw, NOW);

    // Fresh at signing time...
    expect(verify({ "x-insightos-signature": signature }, NOW + 60_000).ok).toBe(true);
    // ...and stale an hour later.
    expect(verify({ "x-insightos-signature": signature }, NOW + 3_600_000)).toEqual({
      ok: false,
      reason: "timestamp_out_of_tolerance",
    });
  });

  it("rejects a signature timestamped in the future", () => {
    const signature = service.sign(SECRET, raw, NOW + 3_600_000);
    expect(verify({ "x-insightos-signature": signature }, NOW)).toEqual({
      ok: false,
      reason: "timestamp_out_of_tolerance",
    });
  });

  it("rejects an attempt to reuse a signature under a newer timestamp", () => {
    // The timestamp is inside the signed material, so editing `t` to look fresh
    // invalidates the digest rather than extending the window.
    const original = service.sign(SECRET, raw, NOW - 3_600_000);
    const digest = original.split("v1=")[1];
    const forged = `t=${Math.floor(NOW / 1000)},v1=${digest}`;

    expect(verify({ "x-insightos-signature": forged })).toEqual({
      ok: false,
      reason: "signature_mismatch",
    });
  });

  it("reports a missing or malformed header distinctly", () => {
    expect(verify({})).toEqual({ ok: false, reason: "missing_signature" });
    expect(verify({ "x-insightos-signature": "garbage" })).toEqual({
      ok: false,
      reason: "malformed_signature",
    });
    expect(verify({ "x-insightos-signature": "t=abc,v1=def" })).toEqual({
      ok: false,
      reason: "malformed_signature",
    });
  });
});

describe("GitHub signature scheme", () => {
  const raw = body({ action: "completed" });

  it("accepts a correctly signed delivery", () => {
    const digest = createHmac("sha256", SECRET).update(raw).digest("hex");

    const result = service.verify({
      scheme: "github",
      secret: SECRET,
      rawBody: raw,
      headers: { "x-hub-signature-256": `sha256=${digest}` },
      toleranceSeconds: 300,
      now: NOW,
    });

    expect(result.ok).toBe(true);
  });

  it("rejects a tampered body", () => {
    const digest = createHmac("sha256", SECRET).update(raw).digest("hex");

    const result = service.verify({
      scheme: "github",
      secret: SECRET,
      rawBody: body({ action: "completed", extra: 1 }),
      headers: { "x-hub-signature-256": `sha256=${digest}` },
      toleranceSeconds: 300,
      now: NOW,
    });

    expect(result).toEqual({ ok: false, reason: "signature_mismatch" });
  });

  it("requires the sha256= prefix", () => {
    const digest = createHmac("sha256", SECRET).update(raw).digest("hex");

    expect(
      service.verify({
        scheme: "github",
        secret: SECRET,
        rawBody: raw,
        headers: { "x-hub-signature-256": digest },
        toleranceSeconds: 300,
        now: NOW,
      }),
    ).toEqual({ ok: false, reason: "malformed_signature" });
  });
});

describe("Slack signature scheme", () => {
  const raw = body({ type: "event_callback", team_id: "T1" });

  function verify(
    headers: Record<string, string | undefined>,
    now = NOW,
    rawBody: Buffer = raw,
  ) {
    return service.verify({
      scheme: "slack",
      secret: SECRET,
      rawBody,
      headers,
      toleranceSeconds: 300,
      now,
    });
  }

  it("accepts a signature it produced", () => {
    const signed = service.signSlack(SECRET, raw, NOW);
    expect(
      verify({
        "x-slack-signature": signed.signature,
        "x-slack-request-timestamp": signed.timestamp,
      }).ok,
    ).toBe(true);
  });

  it("rejects a tampered body", () => {
    const signed = service.signSlack(SECRET, raw, NOW);
    expect(
      verify(
        {
          "x-slack-signature": signed.signature,
          "x-slack-request-timestamp": signed.timestamp,
        },
        NOW,
        body({ type: "event_callback", team_id: "T1", injected: true }),
      ),
    ).toEqual({ ok: false, reason: "signature_mismatch" });
  });

  it("rejects a replayed delivery outside the tolerance", () => {
    const signed = service.signSlack(SECRET, raw, NOW);
    expect(
      verify(
        {
          "x-slack-signature": signed.signature,
          "x-slack-request-timestamp": signed.timestamp,
        },
        NOW + 3_600_000,
      ),
    ).toEqual({ ok: false, reason: "timestamp_out_of_tolerance" });
  });

  it("rejects a missing or malformed header", () => {
    expect(verify({})).toEqual({ ok: false, reason: "missing_signature" });
    const signed = service.signSlack(SECRET, raw, NOW);
    expect(
      verify({
        "x-slack-signature": signed.signature.slice("v0=".length),
        "x-slack-request-timestamp": signed.timestamp,
      }),
    ).toEqual({ ok: false, reason: "malformed_signature" });
  });
});

describe("dual-secret verification", () => {
  const raw = body({ eventType: "checkout.completed" });
  const previous = "whsec_previous";
  const current = SECRET;

  it("accepts a signature made with the previous secret", () => {
    const signature = service.sign(previous, raw, NOW);
    expect(
      service.verifyWithSecrets({
        scheme: "insightos",
        secrets: [current, previous],
        rawBody: raw,
        headers: { "x-insightos-signature": signature },
        toleranceSeconds: 300,
        now: NOW,
      }).ok,
    ).toBe(true);
  });

  it("still prefers the current secret", () => {
    const signature = service.sign(current, raw, NOW);
    expect(
      service.verifyWithSecrets({
        scheme: "insightos",
        secrets: [current, previous],
        rawBody: raw,
        headers: { "x-insightos-signature": signature },
        toleranceSeconds: 300,
        now: NOW,
      }).ok,
    ).toBe(true);
  });

  it("rejects when neither secret matches", () => {
    const signature = service.sign("whsec_other", raw, NOW);
    expect(
      service.verifyWithSecrets({
        scheme: "insightos",
        secrets: [current, previous],
        rawBody: raw,
        headers: { "x-insightos-signature": signature },
        toleranceSeconds: 300,
        now: NOW,
      }),
    ).toEqual({ ok: false, reason: "signature_mismatch" });
  });
});
