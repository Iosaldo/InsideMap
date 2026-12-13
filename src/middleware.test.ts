import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import { middleware } from "./middleware";
import { SESSION_COOKIE } from "@/lib/auth/session";

function unsignedToken(claims: Record<string, unknown>): string {
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `header.${payload}.signature`;
}

function request(path: string, cookies: Record<string, string> = {}) {
  const headers = new Headers();
  const cookie = Object.entries(cookies)
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
  if (cookie) headers.set("cookie", cookie);
  return new NextRequest(new URL(path, "http://console.test"), { headers });
}

const liveClaims = {
  sub: "usr_1",
  org: "org_1",
  sid: "sid_1",
  role: "owner",
  exp: Math.floor(Date.now() / 1000) + 900,
};

describe("middleware session resume", () => {
  it("lets a live session through to the console", () => {
    const response = middleware(request("/dashboard", { [SESSION_COOKIE]: unsignedToken(liveClaims) }));
    expect(response.status).toBe(200);
  });

  it("resumes after the access JWT expires, even though the refresh cookie is not on the page request", () => {
    // Browsers do not send `insightos_refresh` (path `/api`) on GET /dashboard.
    // The expired access cookie is the only signal left; without it the person
    // is asked for a password while a valid refresh token is still stored.
    const expired = unsignedToken({ ...liveClaims, exp: Math.floor(Date.now() / 1000) - 120 });
    const response = middleware(request("/dashboard", { [SESSION_COOKIE]: expired }));

    expect(response.status).toBe(307);
    const location = response.headers.get("location") ?? "";
    expect(location).toContain("/login");
    expect(location).toContain("resume=1");
    expect(location).toContain("next=%2Fdashboard");
  });

  it("resumes inside the access-token skew window, before the JWT is actually expired", () => {
    const skewing = unsignedToken({ ...liveClaims, exp: Math.floor(Date.now() / 1000) + 5 });
    const response = middleware(request("/signals", { [SESSION_COOKIE]: skewing }));

    expect(response.status).toBe(307);
    expect(response.headers.get("location") ?? "").toContain("resume=1");
  });

  it("asks for a password when there is no access cookie at all", () => {
    const response = middleware(request("/dashboard"));

    expect(response.status).toBe(307);
    expect(response.headers.get("location") ?? "").not.toContain("resume=1");
  });

  it("sends a signed-in visitor from /signup?plan= to billing checkout, not the dashboard", () => {
    const response = middleware(
      request("/signup?plan=growth", { [SESSION_COOKIE]: unsignedToken(liveClaims) }),
    );

    expect(response.status).toBe(307);
    expect(response.headers.get("location") ?? "").toContain("/settings/billing?plan=growth");
  });

  it("still sends a signed-in visitor from /signup without a plan to the dashboard", () => {
    const response = middleware(request("/signup", { [SESSION_COOKIE]: unsignedToken(liveClaims) }));

    expect(response.status).toBe(307);
    expect(response.headers.get("location") ?? "").toMatch(/\/dashboard$/);
  });
});
