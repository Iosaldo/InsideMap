import { describe, expect, it } from "vitest";

import { emailVerificationIsEnforced } from "./email-verification";

describe("emailVerificationIsEnforced", () => {
  it("always runs in production and in the test suite", () => {
    expect(emailVerificationIsEnforced({ configured: false }, { isProduction: true, isTest: false })).toBe(
      true,
    );
    expect(emailVerificationIsEnforced({ configured: false }, { isProduction: false, isTest: true })).toBe(
      true,
    );
  });

  it("follows the mailer in local development", () => {
    expect(emailVerificationIsEnforced({ configured: false }, { isProduction: false, isTest: false })).toBe(
      false,
    );
    expect(emailVerificationIsEnforced({ configured: true }, { isProduction: false, isTest: false })).toBe(
      true,
    );
  });
});
