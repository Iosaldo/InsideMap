import { describe, expect, it } from "vitest";

import {
  DEFAULT_SIGNED_IN_PATH,
  decodeAccessToken,
  isSafeRedirect,
  readSession,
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
  });

  it("rejects open redirects", () => {
    expect(isSafeRedirect("https://evil.example/steal")).toBe(false);
    expect(isSafeRedirect("//evil.example/steal")).toBe(false);
    expect(isSafeRedirect("/\\evil.example")).toBe(false);
    expect(isSafeRedirect("dashboard")).toBe(false);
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
