import { describe, expect, it } from "vitest";

import { parseCreateAccountRequest } from "./account-request";
import { AppError } from "../../common/errors/app-error";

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
    expect(parseCreateAccountRequest({ name: "Acme Corporation" })).toEqual({
      name: "Acme Corporation",
      slug: "acme-corporation",
      plan: "trial",
      region: "eu-west-1",
    });
  });

  it("prefers an explicit slug over the derived one", () => {
    expect(parseCreateAccountRequest({ name: "Acme Corporation", slug: "ACME" }).slug).toBe("acme");
  });

  it("rejects unknown fields instead of dropping them", () => {
    // The failure mode this prevents: `plann` silently provisioning a trial.
    const error = expectRejection({ name: "Acme", plann: "business" });
    expect(error.status).toBe(422);
    expect(error.detail).toContain("plann");
  });

  it("names the derived slug when the name yields an unusable one", () => {
    const error = expectRejection({ name: "株式会社" });
    expect(error.detail).toContain("provide one explicitly");
  });

  it("names the slug it judged even when the caller only sent a name", () => {
    const error = expectRejection({ name: "Admin" });
    expect(error.detail).toContain('"admin"');
    expect(error.detail).toContain("reserved");
  });

  it("rejects a reserved slug", () => {
    expect(expectRejection({ name: "API", slug: "api" }).detail).toContain("reserved");
  });

  it("rejects a plan outside the enum", () => {
    expect(expectRejection({ name: "Acme", plan: "unlimited" }).code).toBe("invalid_payload");
  });

  it("rejects a region that is not region-shaped", () => {
    expect(expectRejection({ name: "Acme", region: "moon" }).detail).toContain("eu-west-1");
  });
});
