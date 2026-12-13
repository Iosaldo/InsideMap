import { afterEach, describe, expect, it, vi } from "vitest";

import { rotateRefreshToken } from "./rotate-session";

const API = "http://api.test/api/v1";

const fetchMock = vi.fn();

afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function session(suffix: string) {
  return { accessToken: `access-${suffix}`, refreshToken: `refresh-${suffix}`, expiresIn: 900 };
}

describe("rotateRefreshToken", () => {
  it("spends one refresh token once across overlapping callers", async () => {
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockResolvedValue(json({ data: session("2") }));

    const token = `fresh-${Math.random()}`;
    const [first, second, third] = await Promise.all([
      rotateRefreshToken(API, token),
      rotateRefreshToken(API, token),
      rotateRefreshToken(API, token),
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(first).toEqual(second);
    expect(second).toEqual(third);
    expect(first).toEqual({ ok: true, session: session("2") });
  });

  it("does not treat an unreachable API as a revoked session", async () => {
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockRejectedValue(new Error("ECONNREFUSED"));

    const result = await rotateRefreshToken(API, `down-${Math.random()}`);

    expect(result).toEqual({ ok: false, reason: "unreachable" });
  });

  it("reports a refused token as rejected, not unreachable", async () => {
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockResolvedValue(json({}, 401));

    const result = await rotateRefreshToken(API, `spent-${Math.random()}`);

    expect(result).toEqual({ ok: false, reason: "rejected" });
  });

  it("rejects a malformed API payload rather than writing empty cookies", async () => {
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockResolvedValue(json({ data: { accessToken: "", refreshToken: "x", expiresIn: 900 } }));

    const result = await rotateRefreshToken(API, `empty-${Math.random()}`);

    expect(result).toEqual({ ok: false, reason: "rejected" });
  });
});
