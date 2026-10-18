import { createHmac } from "node:crypto";

import { describe, expect, it } from "vitest";

import { AppError } from "../../common/errors/app-error";
import { verifyStripeSignature } from "./stripe.provider";

describe("verifyStripeSignature", () => {
  const secret = "whsec_test_secret";
  const body = Buffer.from('{"id":"evt_1","type":"invoice.paid"}');
  const now = 1_700_000_000_000;

  it("accepts a matching v1 signature", () => {
    const t = Math.floor(now / 1000);
    const v1 = createHmac("sha256", secret).update(`${t}.${body.toString("utf8")}`).digest("hex");
    expect(() => verifyStripeSignature(body, `t=${t},v1=${v1}`, secret, 300, now)).not.toThrow();
  });

  it("rejects a tampered signature", () => {
    const t = Math.floor(now / 1000);
    expect(() => verifyStripeSignature(body, `t=${t},v1=${"ab".repeat(32)}`, secret, 300, now)).toThrow(AppError);
  });
});
