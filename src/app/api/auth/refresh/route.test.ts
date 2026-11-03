import { beforeEach, describe, expect, it, vi } from "vitest";

const cookieValue = vi.fn();

vi.mock("next/headers", () => ({
  cookies: () => Promise.resolve({ get: (name: string) => cookieValue(name) }),
}));

vi.mock("@/lib/auth/server", () => ({
  API_URL: "http://api.test/api/v1",
}));

vi.mock("@/lib/auth/cookies", () => ({
  setSessionCookies: vi.fn(),
  clearSessionCookies: vi.fn(),
}));

const { POST } = await import("./route");
const { clearSessionCookies, setSessionCookies } = await import("@/lib/auth/cookies");

const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  cookieValue.mockReturnValue({ value: `refresh-${Math.random()}` });
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("POST /api/auth/refresh", () => {
  it("sets cookies from a successful rotation and never returns the tokens", async () => {
    fetchMock.mockResolvedValue(
      json({
        data: {
          accessToken: "access-2",
          refreshToken: "refresh-2",
          expiresIn: 900,
          profile: { id: "usr_1" },
        },
      }),
    );

    const response = await POST();
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({ data: { profile: { id: "usr_1" } } });
    expect(setSessionCookies).toHaveBeenCalled();
    expect(JSON.stringify(body)).not.toContain("access-2");
    expect(JSON.stringify(body)).not.toContain("refresh-2");
  });

  it("clears cookies when the token is refused, but not when the API is down", async () => {
    fetchMock.mockRejectedValue(new Error("ECONNREFUSED"));

    const down = await POST();
    expect(down.status).toBe(503);
    expect(clearSessionCookies).not.toHaveBeenCalled();

    cookieValue.mockReturnValue({ value: `spent-${Math.random()}` });
    fetchMock.mockResolvedValue(json({}, 401));

    const refused = await POST();
    expect(refused.status).toBe(401);
    expect(clearSessionCookies).toHaveBeenCalled();
  });

  it("shares one upstream refresh with the proxy for the same cookie", async () => {
    const token = `shared-${Math.random()}`;
    cookieValue.mockReturnValue({ value: token });
    fetchMock.mockResolvedValue(
      json({ data: { accessToken: "access-2", refreshToken: "refresh-2", expiresIn: 900 } }),
    );

    const { rotateRefreshToken } = await import("@/lib/auth/rotate-session");

    await Promise.all([POST(), rotateRefreshToken("http://api.test/api/v1", token)]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
