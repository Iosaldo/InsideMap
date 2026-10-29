/**
 * The console's hop onto GitHub sign-in. It must never require a session — the
 * route exists to produce one — and a provider the API has not configured must
 * land back on `/login`, not as JSON in the address bar.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/server", () => ({
  API_URL: "http://api.test/api/v1",
  readSessionCookies: vi.fn(),
}));

const { GET } = await import("./route");

const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
});

function call(provider: string, redirectTo?: string) {
  const url = new URL(`http://console.test/api/auth/oauth/${provider}`);
  if (redirectTo) url.searchParams.set("redirectTo", redirectTo);
  return GET(new NextRequest(url), { params: Promise.resolve({ provider }) });
}

describe("start", () => {
  it("302s to the provider URL the API composed", async () => {
    fetchMock.mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: { location: "https://github.com/login/oauth/authorize?client_id=x" },
      }),
    );

    const response = await call("github", "/dashboard");

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://github.com/login/oauth/authorize?client_id=x",
    );
    expect(fetchMock).toHaveBeenCalledWith(
      expect.objectContaining({
        href: "http://api.test/api/v1/auth/oauth/github?redirectTo=%2Fdashboard",
      }),
      expect.objectContaining({ redirect: "manual" }),
    );
  });

  it("drops an open redirect before asking the API", async () => {
    fetchMock.mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: { location: "https://github.com/login/oauth/authorize" },
      }),
    );

    await call("github", "https://evil.example/steal");

    const [target] = fetchMock.mock.calls[0] as [URL];
    expect(target.searchParams.get("redirectTo")).toBe("/dashboard");
  });

  it("sends an unconfigured provider back to the public Render host", async () => {
    process.env.RENDER_EXTERNAL_URL = "https://insidemap.onrender.com";
    fetchMock.mockResolvedValue(new Response("{}", { status: 503 }));

    const request = new NextRequest("https://localhost:10000/api/auth/oauth/github", {
      headers: { host: "localhost:10000" },
    });
    const response = await GET(request, { params: Promise.resolve({ provider: "github" }) });

    expect(response.headers.get("location")).toBe(
      "https://insidemap.onrender.com/login?oauth_error=not_configured",
    );
    delete process.env.RENDER_EXTERNAL_URL;
  });

  it("sends an unconfigured provider back to sign-in", async () => {
    fetchMock.mockResolvedValue(new Response("{}", { status: 503 }));

    const response = await call("github");

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toContain("oauth_error=not_configured");
  });

  it("refuses a provider the console does not offer", async () => {
    const response = await call("myspace");

    expect(fetchMock).not.toHaveBeenCalled();
    expect(response.headers.get("location")).toContain("oauth_error=invalid_request");
  });

  it("does not forward an API Location that is not the provider", async () => {
    fetchMock.mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: { location: "https://evil.example/steal" },
      }),
    );

    const response = await call("github");

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toContain("oauth_error=invalid_request");
    expect(response.headers.get("location")).not.toContain("evil.example");
  });

  it("accepts Google's authorize host", async () => {
    fetchMock.mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: { location: "https://accounts.google.com/o/oauth2/v2/auth?client_id=x" },
      }),
    );

    const response = await call("google");

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://accounts.google.com/o/oauth2/v2/auth?client_id=x",
    );
  });
});
