import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/server", () => ({
  API_URL: "http://api.test/api/v1",
}));

const { POST } = await import("./route");

const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
});

describe("POST /api/auth/forgot-password", () => {
  it("forwards the address and returns only { delivered }", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          data: { delivered: true, token: "must-never-reach-the-browser" },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const response = await POST(
      new Request("http://console.test/api/auth/forgot-password", {
        method: "POST",
        body: JSON.stringify({ email: "ops@acme.test" }),
      }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { delivered: true } });
    expect(fetchMock).toHaveBeenCalledWith(
      "http://api.test/api/v1/auth/forgot-password",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ email: "ops@acme.test" }),
      }),
    );
  });

  it("answers the same shape for a malformed body, without calling the API", async () => {
    const response = await POST(
      new Request("http://console.test/api/auth/forgot-password", {
        method: "POST",
        body: "not-json",
      }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { delivered: false } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("passes a 429 through so the form can tell the person to wait", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ error: { code: "rate_limited", message: "Slow down." } }), {
        status: 429,
        headers: { "content-type": "application/json" },
      }),
    );

    const response = await POST(
      new Request("http://console.test/api/auth/forgot-password", {
        method: "POST",
        body: JSON.stringify({ email: "ops@acme.test" }),
      }),
    );

    expect(response.status).toBe(429);
  });
});
