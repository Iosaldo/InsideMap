import { createHmac, timingSafeEqual } from "node:crypto";

import { Injectable } from "@nestjs/common";

/**
 * Webhook signature verification.
 *
 * Three properties are required and all three are load-bearing:
 *
 *  1. authenticity — the body was signed with a secret only we and the sender
 *     hold;
 *  2. integrity — the signature covers the exact bytes received, not a
 *     re-serialised object; and
 *  3. freshness — a signed timestamp inside the signed payload, checked against
 *     a tolerance window, so a captured delivery cannot be replayed later.
 *
 * Point 2 is why every verifier takes a raw `Buffer`. Verifying against
 * `JSON.stringify(req.body)` is the classic mistake: key order, unicode escaping
 * and number formatting all change under a parse/serialise round-trip, so the
 * check either fails on valid input or, if made lenient to compensate, stops
 * checking anything meaningful.
 */

export type SignatureScheme = "insightos" | "github" | "stripe" | "slack";

export type VerificationFailure =
  | "missing_signature"
  | "malformed_signature"
  | "unknown_scheme"
  | "timestamp_out_of_tolerance"
  | "signature_mismatch";

export type VerificationResult =
  | { ok: true; signedAt: number | null }
  | { ok: false; reason: VerificationFailure };

export interface VerificationInput {
  scheme: SignatureScheme;
  secret: string;
  rawBody: Buffer;
  headers: Readonly<Record<string, string | undefined>>;
  toleranceSeconds: number;
  now: number;
}

@Injectable()
export class WebhookSignatureService {
  verify(input: VerificationInput): VerificationResult {
    switch (input.scheme) {
      case "insightos":
      case "stripe":
        // Both use a `t=<unix>,v1=<hex>` header over `<t>.<body>`. Stripe's
        // scheme is reproduced rather than aliased so that a future divergence
        // is a change here and not a surprise in production.
        return this.verifyTimestamped(input);
      case "github":
        return this.verifyGitHub(input);
      case "slack":
        return this.verifySlack(input);
      default:
        return { ok: false, reason: "unknown_scheme" };
    }
  }

  /**
   * Tries secrets in order — current, then the previous one still inside its
   * grace window. A mismatch is the only failure another secret can fix; a
   * missing header or a stale timestamp would fail the same way on both.
   */
  verifyWithSecrets(
    input: Omit<VerificationInput, "secret"> & { secrets: readonly string[] },
  ): VerificationResult {
    let last: VerificationResult = { ok: false, reason: "signature_mismatch" };

    for (const secret of input.secrets) {
      const result = this.verify({ ...input, secret });
      if (result.ok) return result;
      last = result;
      if (result.reason !== "signature_mismatch") return result;
    }

    return last;
  }

  private verifyTimestamped(input: VerificationInput): VerificationResult {
    const header =
      input.headers["x-insightos-signature"] ?? input.headers["stripe-signature"];
    if (!header) return { ok: false, reason: "missing_signature" };

    const parts = new Map<string, string>();
    for (const segment of header.split(",")) {
      const separator = segment.indexOf("=");
      if (separator <= 0) continue;
      parts.set(segment.slice(0, separator).trim(), segment.slice(separator + 1).trim());
    }

    const timestampRaw = parts.get("t");
    const provided = parts.get("v1");
    if (!timestampRaw || !provided) return { ok: false, reason: "malformed_signature" };

    const signedAtSeconds = Number(timestampRaw);
    if (!Number.isFinite(signedAtSeconds)) return { ok: false, reason: "malformed_signature" };

    const signedAt = signedAtSeconds * 1000;
    // Absolute difference: a signature from the future is as suspect as a stale
    // one, and usually means a misconfigured clock rather than an attack.
    if (Math.abs(input.now - signedAt) > input.toleranceSeconds * 1000) {
      return { ok: false, reason: "timestamp_out_of_tolerance" };
    }

    // The timestamp is inside the signed material, so it cannot be edited to
    // make a captured delivery look fresh.
    const expected = createHmac("sha256", input.secret)
      .update(`${timestampRaw}.`)
      .update(input.rawBody)
      .digest("hex");

    return this.compare(expected, provided, signedAt);
  }

  private verifyGitHub(input: VerificationInput): VerificationResult {
    const header = input.headers["x-hub-signature-256"];
    if (!header) return { ok: false, reason: "missing_signature" };
    if (!header.startsWith("sha256=")) return { ok: false, reason: "malformed_signature" };

    const expected = createHmac("sha256", input.secret).update(input.rawBody).digest("hex");

    // GitHub's scheme signs only the body, so it carries no timestamp and
    // offers no replay protection of its own. Delivery-id idempotency is what
    // limits the damage of a replayed GitHub delivery.
    return this.compare(expected, header.slice("sha256=".length), null);
  }

  /**
   * Slack Events API `v0:` — HMAC-SHA256 of `v0:{timestamp}:{rawBody}`.
   *
   * The timestamp is a separate header and is also inside the signed material,
   * so editing it to look fresh invalidates the digest.
   */
  private verifySlack(input: VerificationInput): VerificationResult {
    const header = input.headers["x-slack-signature"];
    const timestampRaw = input.headers["x-slack-request-timestamp"];
    if (!header || !timestampRaw) return { ok: false, reason: "missing_signature" };
    if (!header.startsWith("v0=")) return { ok: false, reason: "malformed_signature" };

    const signedAtSeconds = Number(timestampRaw);
    if (!Number.isFinite(signedAtSeconds)) return { ok: false, reason: "malformed_signature" };

    const signedAt = signedAtSeconds * 1000;
    if (Math.abs(input.now - signedAt) > input.toleranceSeconds * 1000) {
      return { ok: false, reason: "timestamp_out_of_tolerance" };
    }

    const expected = createHmac("sha256", input.secret)
      .update(`v0:${timestampRaw}:`)
      .update(input.rawBody)
      .digest("hex");

    return this.compare(expected, header.slice("v0=".length), signedAt);
  }

  private compare(
    expected: string,
    provided: string,
    signedAt: number | null,
  ): VerificationResult {
    const expectedBuffer = Buffer.from(expected, "utf8");
    const providedBuffer = Buffer.from(provided, "utf8");

    if (expectedBuffer.length !== providedBuffer.length) {
      return { ok: false, reason: "signature_mismatch" };
    }
    if (!timingSafeEqual(expectedBuffer, providedBuffer)) {
      return { ok: false, reason: "signature_mismatch" };
    }

    return { ok: true, signedAt };
  }

  /** Produces a signature in the first-party scheme; used by tests and docs. */
  sign(secret: string, rawBody: Buffer, atMs: number): string {
    const timestamp = Math.floor(atMs / 1000);
    const signature = createHmac("sha256", secret)
      .update(`${timestamp}.`)
      .update(rawBody)
      .digest("hex");
    return `t=${timestamp},v1=${signature}`;
  }

  /** Slack Events API signature pair, for tests. */
  signSlack(
    secret: string,
    rawBody: Buffer,
    atMs: number,
  ): { timestamp: string; signature: string } {
    const timestamp = String(Math.floor(atMs / 1000));
    const signature =
      "v0=" +
      createHmac("sha256", secret).update(`v0:${timestamp}:`).update(rawBody).digest("hex");
    return { timestamp, signature };
  }
}
