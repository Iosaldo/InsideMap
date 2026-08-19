import { describe, expect, it } from "vitest";

import { parseCreateAccountRequest } from "./account-request";
import { AppError } from "../../common/errors/app-error";

/**
 * A valid owner, for the cases that are about everything else.
 *
 * Every request carries one now: an account without an owner is an organization
 * nobody can sign into, so the parser refuses it before it can reach the store.
 */
const OWNER = {
  name: "Dana Whitfield",
  email: "dana@acme.test",
  password: "correct-horse-battery-staple",
} as const;

/** Asserts an `AppError` and returns it, so the detail can be inspected. */
function expectRejection(body: unknown): AppError {
  try {
    parseCreateAccountRequest(body);
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    return error as AppError;
  }
  throw new Error("Expected the request to be rejected");
}

describe("parseCreateAccountRequest", () => {
  it("applies the documented defaults", () => {
    expect(parseCreateAccountRequest({ name: "Acme Corporation", owner: OWNER })).toEqual({
      name: "Acme Corporation",
      slug: "acme-corporation",
      plan: "trial",
      region: "eu-west-1",
      owner: OWNER,
    });
  });

  it("prefers an explicit slug over the derived one", () => {
    expect(parseCreateAccountRequest({ name: "Acme Corporation", slug: "ACME" , owner: OWNER }).slug).toBe("acme");
  });

  it("rejects unknown fields instead of dropping them", () => {
    // The failure mode this prevents: `plann` silently provisioning a trial.
    const error = expectRejection({ name: "Acme", plann: "business" , owner: OWNER });
    expect(error.status).toBe(422);
    expect(error.detail).toContain("plann");
  });

  it("names the derived slug when the name yields an unusable one", () => {
    const error = expectRejection({ name: "株式会社" , owner: OWNER });
    expect(error.detail).toContain("provide one explicitly");
  });

  it("names the slug it judged even when the caller only sent a name", () => {
    const error = expectRejection({ name: "Admin" , owner: OWNER });
    expect(error.detail).toContain('"admin"');
    expect(error.detail).toContain("reserved");
  });

  it("rejects a reserved slug", () => {
    expect(expectRejection({ name: "API", slug: "api" , owner: OWNER }).detail).toContain("reserved");
  });

  it("rejects a plan outside the enum", () => {
    expect(expectRejection({ name: "Acme", plan: "unlimited" , owner: OWNER }).code).toBe("invalid_payload");
  });

  it("refuses an account with no owner at all", () => {
    // The defect this schema exists to prevent: an organization and a key with
    // no member, which authenticates machines and locks out every person.
    const error = expectRejection({ name: "Acme Corporation" });
    expect(error.status).toBe(422);
    expect(error.detail).toContain("owner");
  });

  it("refuses a password shorter than the floor", () => {
    const error = expectRejection({
      name: "Acme Corporation",
      owner: { ...OWNER, password: "short" },
    });
    expect(error.detail).toContain("owner.password");
  });

  it("refuses an address that is not an address", () => {
    const error = expectRejection({
      name: "Acme Corporation",
      owner: { ...OWNER, email: "dana at acme dot test" },
    });
    expect(error.detail).toContain("owner.email");
  });

  it("normalises the owner address, so case cannot create two accounts", () => {
    const parsed = parseCreateAccountRequest({
      name: "Acme Corporation",
      owner: { ...OWNER, email: "  Dana@ACME.test " },
    });
    expect(parsed.owner.email).toBe("dana@acme.test");
  });

  it("rejects a region that is not region-shaped", () => {
    expect(expectRejection({ name: "Acme", region: "moon" , owner: OWNER }).detail).toContain("eu-west-1");
  });
});
