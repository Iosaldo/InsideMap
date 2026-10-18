import { describe, expect, it } from "vitest";

import {
  generateBackupCodes,
  generateTotpSecret,
  hashBackupCode,
  normaliseBackupCode,
  otpauthUrl,
  totpCode,
  verifyTotp,
} from "./totp";

describe("totp", () => {
  it("matches RFC 6238 SHA-1 at T=59 (6 digits)", () => {
    // Secret is ASCII "12345678901234567890", the RFC's test key, encoded as
    // unpadded base32 so the same bytes reach HMAC as in the spec.
    const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
    expect(totpCode(secret, 59_000)).toBe("287082");
  });

  it("accepts the neighbouring window and refuses anything further", () => {
    const secret = generateTotpSecret();
    const now = 1_770_000_000_000;
    const nextWindow = now + 30_000;
    const twoWindows = now + 60_000;

    expect(verifyTotp(secret, totpCode(secret, now), now)).toBe(true);
    expect(verifyTotp(secret, totpCode(secret, nextWindow), now)).toBe(true);
    expect(verifyTotp(secret, totpCode(secret, twoWindows), now)).toBe(false);
  });

  it("rejects a wrong code and a malformed one without throwing", () => {
    const secret = generateTotpSecret();
    const now = 1_770_000_000_000;
    const genuine = totpCode(secret, now);
    const flipped = genuine[0] === "0" ? `1${genuine.slice(1)}` : `0${genuine.slice(1)}`;

    expect(verifyTotp(secret, flipped, now)).toBe(false);
    expect(verifyTotp(secret, "12", now)).toBe(false);
    expect(verifyTotp(secret, "abcdef", now)).toBe(false);
    expect(verifyTotp("not-base32!!!", "000000", now)).toBe(false);
  });

  it("builds an otpauth URL an authenticator can import", () => {
    const url = otpauthUrl("ada@northwind.example", "JBSWY3DPEHPK3PXP");
    expect(url).toContain("otpauth://totp/");
    expect(url).toContain("InsideMap");
    expect(url).toContain("secret=JBSWY3DPEHPK3PXP");
    expect(url).toContain("digits=6");
  });
});

describe("backup codes", () => {
  it("issues unique grouped codes and hashes the compact form", () => {
    const codes = generateBackupCodes();
    expect(codes).toHaveLength(8);
    expect(new Set(codes).size).toBe(8);

    for (const code of codes) {
      expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
      expect(hashBackupCode(code)).toBe(hashBackupCode(normaliseBackupCode(code)));
      expect(hashBackupCode(code.toLowerCase().replace("-", " "))).toBe(hashBackupCode(code));
    }
  });
});
