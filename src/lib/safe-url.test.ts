import { describe, expect, it } from "vitest";

import { isOtpauthUrl, isSafeHttpUrl } from "./safe-url";

describe("isSafeHttpUrl", () => {
  it("accepts https URLs and loopback http", () => {
    expect(isSafeHttpUrl("https://checkout.stripe.com/c/pay/cs_test_1")).toBe(true);
    expect(isSafeHttpUrl("http://localhost:4242/checkout")).toBe(true);
    expect(isSafeHttpUrl("http://127.0.0.1:3000/oauth")).toBe(true);
  });

  it("rejects javascript, data, credentials, and cleartext internet URLs", () => {
    expect(isSafeHttpUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeHttpUrl("data:text/html,hi")).toBe(false);
    expect(isSafeHttpUrl("https://user:pass@evil.example/")).toBe(false);
    expect(isSafeHttpUrl("http://evil.example/steal")).toBe(false);
    expect(isSafeHttpUrl("/relative")).toBe(false);
    expect(isSafeHttpUrl("")).toBe(false);
    expect(isSafeHttpUrl(null)).toBe(false);
  });
});

describe("isOtpauthUrl", () => {
  it("accepts authenticator provisioning URIs and nothing else", () => {
    expect(isOtpauthUrl("otpauth://totp/InsideMap:you@acme.test?secret=GEZDGNBV")).toBe(true);
    expect(isOtpauthUrl("https://example.test/otpauth")).toBe(false);
    expect(isOtpauthUrl("javascript:alert(1)")).toBe(false);
  });
});
