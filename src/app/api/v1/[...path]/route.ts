import { NextResponse, type NextRequest } from "next/server";

import { readSession, writeSession, type StoredSession } from "@/lib/session";

/**
 * Backend-for-frontend proxy.
 *
 * The platform API authenticates with an organization-scoped key that carries
 * write scope. A browser cannot hold one: everything shipped to the client is
 * public, and a key in the bundle is a key in every visitor's devtools. So the
 * console calls this application, same-origin, and the credential is attached
 * here — on the server, from an environment variable that is never exposed.
 *
 * This is not a stopgap that gets thrown away when user authentication lands.
 * At that point the proxy stops injecting a shared key and starts forwarding the
 * signed-in user's token instead; the console's transport does not change, and
 * the audit log finally gets a person's name instead of a service credential's.
 *
 * Being same-origin also means no CORS preflight on every request and no cookie
 * or token accessible to client script.
 *
 * When a person is signed in, their access token rides along with the service
 * credential. The API reads the token to name the actor in its audit log, and
 * the key to authorize the call — so "Dana acknowledged this" is recorded
 * instead of "a service credential did".
 */

const API_URL = process.env.INSIGHTOS_API_URL ?? "http://localhost:3001/api/v1";
const API_KEY = process.env.INSIGHTOS_API_KEY;

/**
 * Headers forwarded upstream.
 *
 * An allow-list, not a copy. Passing the inbound headers through wholesale
 * would forward cookies and any client-supplied `x-api-key`, letting a caller
 * choose its own credential through a proxy whose entire purpose is to choose
 * it for them.
 */
const FORWARDED_REQUEST_HEADERS = ["content-type", "accept", "x-request-id"];

/** Response headers worth returning. `content-length` is dropped: the body is re-encoded. */
const FORWARDED_RESPONSE_HEADERS = ["content-type", "x-request-id"];

/**
 * Rotates the access token when it is about to expire.
 *
 * Done ahead of the request rather than in response to a 401, so a refresh never
 * costs the user a retried mutation. A failed rotation is not fatal here: the
 * request proceeds on the service credential alone and the operator sees a
 * signed-out state rather than an error.
 */
async function freshAccessToken(session: StoredSession): Promise<string | null> {
  if (session.accessExpiresAt > Date.now()) return session.accessToken;

  try {
    const response = await fetch(`${API_URL}/auth/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken: session.refreshToken }),
      cache: "no-store",
    });

    if (!response.ok) return null;

    const payload = (await response.json()) as {
      data: { accessToken: string; refreshToken: string; expiresInSeconds: number };
    };

    await writeSession({
      ...session,
      accessToken: payload.data.accessToken,
      refreshToken: payload.data.refreshToken,
      accessExpiresAt: Date.now() + Math.max(0, payload.data.expiresInSeconds - 30) * 1000,
    });

    return payload.data.accessToken;
  } catch {
    return null;
  }
}

async function proxy(request: NextRequest, path: string[]): Promise<Response> {
  if (!API_KEY) {
    // Failing loudly beats proxying anonymously and surfacing as a confusing
    // 401 from a service the user cannot see.
    return NextResponse.json(
      {
        error: {
          code: "proxy_not_configured",
          message: "The API proxy is not configured",
          detail:
            "Set INSIGHTOS_API_KEY (and INSIGHTOS_API_URL) to point this console at a running backend, or unset NEXT_PUBLIC_API_MODE to use the bundled dataset.",
          requestId: "unknown",
        },
      },
      { status: 503 },
    );
  }

  const target = `${API_URL}/${path.join("/")}${request.nextUrl.search}`;

  const headers = new Headers({ "X-API-Key": API_KEY });
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }

  const session = await readSession();
  if (session) {
    const accessToken = await freshAccessToken(session);
    if (accessToken) headers.set("Authorization", `Bearer ${accessToken}`);
  }

  // The client's address, for the audit log. Set here rather than forwarded,
  // because a client-supplied `x-forwarded-for` is a client-chosen IP.
  const clientIp = request.headers.get("x-forwarded-for") ?? request.headers.get("x-real-ip");
  if (clientIp) headers.set("x-forwarded-for", clientIp.split(",")[0]!.trim());

  const userAgent = request.headers.get("user-agent");
  if (userAgent) headers.set("user-agent", userAgent);

  const hasBody = request.method !== "GET" && request.method !== "HEAD";

  let upstream: Response;
  try {
    upstream = await fetch(target, {
      method: request.method,
      headers,
      body: hasBody ? await request.text() : undefined,
      // The console is a live view; a cached proxy response would show an
      // operator a stale estate and give them no way to tell.
      cache: "no-store",
    });
  } catch (cause) {
    // The backend being unreachable is an infrastructure fact, and the console
    // has an offline state that says so. Reporting it as a 500 would send the
    // user hunting for a bug in the application instead.
    return NextResponse.json(
      {
        error: {
          code: "upstream_unavailable",
          message: "The platform API is unreachable",
          detail: cause instanceof Error ? cause.message : "No response from the API.",
          requestId: request.headers.get("x-request-id") ?? "unknown",
        },
      },
      { status: 502 },
    );
  }

  const responseHeaders = new Headers();
  for (const name of FORWARDED_RESPONSE_HEADERS) {
    const value = upstream.headers.get(name);
    if (value) responseHeaders.set(name, value);
  }

  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders,
  });
}

export async function GET(request: NextRequest, context: { params: Promise<{ path: string[] }> }) {
  return proxy(request, (await context.params).path);
}

export async function POST(request: NextRequest, context: { params: Promise<{ path: string[] }> }) {
  return proxy(request, (await context.params).path);
}

export async function PATCH(request: NextRequest, context: { params: Promise<{ path: string[] }> }) {
  return proxy(request, (await context.params).path);
}

export async function DELETE(request: NextRequest, context: { params: Promise<{ path: string[] }> }) {
  return proxy(request, (await context.params).path);
}
