import { describe, expect, it } from "vitest";

import {
  DEFAULT_SIGNED_IN_PATH,
  decodeAccessToken,
  isSafeRedirect,
  readSession,
  safeNotificationHref,
  safeRedirect,
  signInUrl,
} from "./session";

function unsignedToken(claims: Record<string, unknown>): string {
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `header.${payload}.signature`;
}

const liveClaims = {
  sub: "usr_1",
  org: "org_1",
  sid: "sid_1",
  role: "owner",
  exp: Math.floor(Date.now() / 1000) + 900,
};

describe("isSafeRedirect", () => {
  it("accepts a same-origin console path", () => {
    expect(isSafeRedirect("/dashboard")).toBe(true);
    expect(isSafeRedirect("/signals/sig_1?tab=evidence")).toBe(true);
    expect(isSafeRedirect("/onboarding/organization?plan=growth")).toBe(true);
    expect(isSafeRedirect("/settings/billing?plan=starter")).toBe(true);
  });

  it("rejects open redirects", () => {
    expect(isSafeRedirect("https://evil.example/steal")).toBe(false);
    expect(isSafeRedirect("//evil.example/steal")).toBe(false);
    expect(isSafeRedirect("/\\evil.example")).toBe(false);
    expect(isSafeRedirect("dashboard")).toBe(false);
    expect(isSafeRedirect("javascript:alert(1)")).toBe(false);
  });

  it("rejects auth screens that would loop after sign-in", () => {
    expect(isSafeRedirect("/")).toBe(false);
    expect(isSafeRedirect("/login")).toBe(false);
    expect(isSafeRedirect("/login/callback")).toBe(false);
    expect(isSafeRedirect("/signup")).toBe(false);
    expect(isSafeRedirect("/verify-email")).toBe(false);
    expect(isSafeRedirect("/forgot-password")).toBe(false);
    expect(isSafeRedirect("/reset-password")).toBe(false);
  });
});

describe("safeRedirect / signInUrl", () => {
  it("falls back to the dashboard when the destination is not safe", () => {
    expect(safeRedirect("https://evil.example")).toBe(DEFAULT_SIGNED_IN_PATH);
    expect(safeRedirect(null)).toBe(DEFAULT_SIGNED_IN_PATH);
  });

  it("carries a safe path on the sign-in URL", () => {
    expect(signInUrl("/processes/proc_1")).toBe("/login?next=%2Fprocesses%2Fproc_1");
    expect(signInUrl("https://evil.example")).toBe("/login");
  });

  it("asks the login page to resume a session without looping the next path", () => {
    expect(signInUrl("/dashboard", { resume: true })).toBe("/login?next=%2Fdashboard&resume=1");
    expect(signInUrl(undefined, { resume: true })).toBe("/login?resume=1");
  });
});

describe("safeNotificationHref", () => {
  it("keeps console paths and drops anything that would leave the origin", () => {
    expect(safeNotificationHref("/signals/sig_1")).toBe("/signals/sig_1");
    expect(safeNotificationHref("javascript:alert(1)")).toBeNull();
    expect(safeNotificationHref("https://evil.example/steal")).toBeNull();
    expect(safeNotificationHref("//evil.example")).toBeNull();
    expect(safeNotificationHref("/login")).toBeNull();
  });
});

describe("decodeAccessToken / readSession", () => {
  it("reads live claims without verifying the signature", () => {
    const claims = decodeAccessToken(unsignedToken(liveClaims));
    expect(claims).toMatchObject({ sub: "usr_1", org: "org_1", sid: "sid_1", role: "owner" });
    expect(readSession(unsignedToken(liveClaims))).not.toBeNull();
  });

  it("rejects a token that is not three segments, or whose claims are incomplete", () => {
    expect(decodeAccessToken("not-a-jwt")).toBeNull();
    expect(decodeAccessToken(unsignedToken({ sub: "usr_1" }))).toBeNull();
  });

  it("treats an expired token as no session", () => {
    const expired = unsignedToken({ ...liveClaims, exp: Math.floor(Date.now() / 1000) - 30 });
    expect(readSession(expired)).toBeNull();
  });
});
