/**
 * The proxy is the console's only route to the API, and its only authorization
 * is "holds a session cookie" — so the allowlist is what stops a session from
 * reaching endpoints the console has no business calling. That, and the refresh
 * coalescing below, are the two things here whose failure is a security or a
 * mass-logout incident rather than a broken screen.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const readSessionCookies = vi.fn();

vi.mock("@/lib/auth/server", () => ({
  // Mocked wholesale rather than partially: the real module imports
  // `server-only`, which throws the moment a test environment loads it.
  API_URL: "http://api.test/api/v1",
  readSessionCookies: () => readSessionCookies(),
}));

vi.mock("@/lib/auth/cookies", () => ({
  setSessionCookies: vi.fn(),
  clearSessionCookies: vi.fn(),
}));

const { GET, POST, DELETE } = await import("./route");
const { clearSessionCookies } = await import("@/lib/auth/cookies");

const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  readSessionCookies.mockResolvedValue({ accessToken: "access-1", refreshToken: "refresh-1" });
});

/** Builds the `{ params }` shape the App Router hands a catch-all handler. */
function call(handler: typeof GET, path: string, init: { method?: string; body?: string } = {}) {
  // NextRequest rather than Request: the handler reads `nextUrl.search` to
  // carry the query string through, which a plain Request does not have.
  const request = new NextRequest(`http://console.test/api/proxy/${path}`, {
    method: init.method ?? "GET",
    body: init.body,
  });

  return handler(request, { params: Promise.resolve({ path: path.split("/") }) });
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("allowlist", () => {
  it.each([
    "signals",
    "processes/proc_1",
    "overview/kpis",
    "auth/me",
    "auth/mfa/enroll",
    "auth/verification-link",
    "billing",
    "plans",
  ])(
    "forwards %s",
    async (path) => {
      fetchMock.mockResolvedValue(json({ data: [] }));

      const response = await call(GET, path);

      expect(response.status).toBe(200);
      expect(fetchMock).toHaveBeenCalledWith(
        `http://api.test/api/v1/${path}`,
        expect.objectContaining({ method: "GET" }),
      );
    },
  );

  it.each([
    // Mints cookies this handler only reads, and has its own route under /api/auth.
    "auth/login",
    "auth/refresh",
    // Operator-only: provisioning a tenant is not a console action.
    "accounts",
    // Ingestion. A session must never be able to write events.
    "ingest",
    // Sign-in OAuth callbacks land on the API host, not this proxy. A path that
    // begins with `api` is not an allowed prefix, and must stay that way.
    "api/v1/auth/oauth/google/callback",
    // Path traversal must not walk out of an allowed prefix.
    "integrations/../auth/refresh",
    "../auth/refresh",
    "signals/./me",
    "auth/me/..",
  ])("refuses %s", async (path) => {
    const response = await call(GET, path);

    expect(response.status).toBe(404);
    // Absent, not forbidden: which endpoints exist behind here is not something
    // this route needs to confirm.
    expect(await response.json()).toMatchObject({ error: { code: "not_found" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not let an allowed prefix match a longer word", async () => {
    const response = await call(GET, "eventsource");

    expect(response.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("session", () => {
  it("refuses a request with no cookies at all", async () => {
    readSessionCookies.mockResolvedValue({ accessToken: undefined, refreshToken: undefined });

    const response = await call(GET, "signals");

    expect(response.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("serves health with no session, so a probe works before anyone signs in", async () => {
    readSessionCookies.mockResolvedValue({ accessToken: undefined, refreshToken: undefined });
    fetchMock.mockResolvedValue(json({ status: "ok" }));

    const response = await call(GET, "health");

    expect(response.status).toBe(200);
    // No Authorization header: there is no token, and inventing one would turn
    // a public probe into a 401.
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(new Headers(init.headers).get("authorization")).toBeNull();
  });

  it("attaches the access token as a bearer", async () => {
    fetchMock.mockResolvedValue(json({ data: [] }));

    await call(GET, "signals");

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer access-1");
  });

  it("marks the response uncacheable", async () => {
    fetchMock.mockResolvedValue(json({ data: [] }));

    const response = await call(GET, "signals");

    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("answers 503 rather than throwing when the API is unreachable", async () => {
    fetchMock.mockRejectedValue(new Error("ECONNREFUSED"));

    const response = await call(GET, "signals");

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: "api_unreachable" } });
  });
});

describe("refresh", () => {
  it("refreshes once on 401 and retries the request exactly once", async () => {
    fetchMock
      .mockResolvedValueOnce(json({}, 401))
      .mockResolvedValueOnce(
        json({ data: { accessToken: "access-2", refreshToken: "refresh-2", expiresIn: 900 } }),
      )
      .mockResolvedValueOnce(json({}, 401));

    const response = await call(GET, "signals");

    // A second 401 after a successful refresh is the API refusing on the
    // merits, not a stale token — retrying again would loop.
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(response.status).toBe(401);
  });

  it("spends one refresh token once across overlapping requests", async () => {
    /**
     * The API treats a second presentation of a spent refresh token as theft
     * and revokes every session the account holds. A console screen fires
     * several requests at once and all of them carry the same cookie, so
     * without coalescing an expired access token logs the person out of
     * everything.
     */
    readSessionCookies.mockResolvedValue({ accessToken: undefined, refreshToken: "refresh-fresh" });

    fetchMock.mockImplementation((url: string) =>
      String(url).endsWith("/auth/refresh")
        ? Promise.resolve(
            json({ data: { accessToken: "access-2", refreshToken: "refresh-2", expiresIn: 900 } }),
          )
        : Promise.resolve(json({ data: [] })),
    );

    await Promise.all([call(GET, "signals"), call(GET, "processes"), call(GET, "overview/kpis")]);

    const refreshCalls = fetchMock.mock.calls.filter(([url]) =>
      String(url).endsWith("/auth/refresh"),
    );
    expect(refreshCalls).toHaveLength(1);
  });

  it("clears the session when the refresh token is rejected", async () => {
    readSessionCookies.mockResolvedValue({ accessToken: undefined, refreshToken: "spent" });
    fetchMock.mockResolvedValue(json({}, 401));

    const response = await call(GET, "signals");

    expect(response.status).toBe(401);
    expect(clearSessionCookies).toHaveBeenCalled();
  });

  it("does not clear the session when the API is unreachable during refresh", async () => {
    readSessionCookies.mockResolvedValue({
      accessToken: undefined,
      refreshToken: `down-${Math.random()}`,
    });
    fetchMock.mockRejectedValue(new Error("ECONNREFUSED"));

    const response = await call(GET, "signals");

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: "api_unreachable" } });
    expect(clearSessionCookies).not.toHaveBeenCalled();
  });
});

describe("response shape", () => {
  it("keeps a 204 bodiless", async () => {
    // Constructing a Response with a body on 204 throws, which turned every
    // successful DELETE behind this proxy into a 500 for an operation that had
    // already happened.
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));

    const response = await call(DELETE, "signals/sig_1", { method: "DELETE" });

    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
  });

  it("forwards a POST body", async () => {
    fetchMock.mockResolvedValue(json({ data: { id: "sim_1" } }, 201));

    await call(POST, "simulations", { method: "POST", body: '{"name":"peak"}' });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.body).toBe('{"name":"peak"}');
  });
});
