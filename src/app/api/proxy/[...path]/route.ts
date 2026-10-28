import { NextResponse, type NextRequest } from "next/server";

import { clearSessionCookies, setSessionCookies } from "@/lib/auth/cookies";
import { API_URL, readSessionCookies } from "@/lib/auth/server";

/**
 * The console's route to the API.
 *
 * The browser calls `/api/proxy/<path>`; this handler attaches the session and
 * forwards it. The reason for the hop is not convenience: the access token lives
 * in an httpOnly cookie, which is the one place a cross-site scripting bug
 * cannot reach it, and calling the API directly from the browser would mean
 * putting a token somewhere script can read.
 */

/**
 * What the console is allowed to reach through here.
 *
 * An open tunnel to the API would expose every endpoint the API has — including
 * ones the console has no business calling — behind a route whose only
 * authorization is "has a session cookie". Adding a surface to the console
 * should be a deliberate line in this list.
 */
const ALLOWED_PREFIXES = [
  "signals",
  "events",
  "health",
  "integrations",
  "overview",
  "processes",
  "recommendations",
  "simulations",
  "organizations",
  "members",
  "permissions",
  "audit",
  "notifications",
  "api-keys",
  "webhooks",
  "settings",
  "billing",
  "plans",
];

/**
 * Single endpoints allowed beyond those prefixes.
 *
 * `auth/me` is a read of the caller's own profile and the permissions the API
 * will enforce, so the console needs it on every page. The rest of `auth/` is
 * deliberately absent: login, refresh and logout mint or rotate the cookies this
 * handler only reads, and they have their own routes under `/api/auth` that know
 * how to set them.
 */
const ALLOWED_PATHS = [
  "auth/me",
  "auth/mfa/enroll",
  "auth/mfa/confirm",
  "auth/mfa/disable",
  // Leftover unverified sessions reissue from /verify-email through the proxy.
  "auth/verification-link",
];

const PUBLIC_PATHS = new Set(["health", "health/live", "health/ready", "plans"]);

const FORWARDED_REQUEST_HEADERS = ["content-type", "x-request-id"];

type Handler = (
  request: NextRequest,
  context: { params: Promise<{ path: string[] }> },
) => Promise<NextResponse>;

async function handle(request: NextRequest, params: Promise<{ path: string[] }>): Promise<NextResponse> {
  const { path } = await params;
  const target = resolveProxyTarget(path);

  if (target === null || !isAllowed(target.split("/").filter(Boolean), target)) {
    // Reported as absent rather than forbidden: which endpoints exist behind
    // the proxy is not something this route needs to confirm.
    return NextResponse.json(
      { error: { code: "not_found", message: "No such endpoint." } },
      { status: 404 },
    );
  }

  const publicPath = PUBLIC_PATHS.has(target);

  const { accessToken, refreshToken } = await readSessionCookies();
  if (!publicPath && !accessToken && !refreshToken) {
    return unauthenticated();
  }

  const body = await readBody(request);
  let token = accessToken;
  let rotated: RefreshedSession | null = null;

  // With no access token but a live refresh cookie there is nothing to try
  // first — go straight to refreshing rather than spending a round trip on a
  // request that is certain to be rejected.
  if (!token && refreshToken) {
    rotated = await refreshSession(refreshToken);
    if (!rotated) return expired();
    token = rotated.accessToken;
  }

  let upstream = await forward(request, target, publicPath ? undefined : token, body);

  if (upstream.status === 401 && refreshToken && !rotated) {
    rotated = await refreshSession(refreshToken);
    if (!rotated) return expired();

    // One retry only. A second 401 after a successful refresh is the API
    // refusing the request on its merits, not a stale token.
    upstream = await forward(request, target, rotated.accessToken, body);
  }

  /**
   * A bodiless status stays bodiless.
   *
   * 204 and 304 are defined to carry no body, and constructing a `Response`
   * with one throws — which turned every successful DELETE behind this proxy
   * into a 500 even though the API had answered 204 and the deletion had
   * already happened. The caller saw a server error for an operation that
   * succeeded, which is the worst possible pairing.
   */
  const bodiless = upstream.status === 204 || upstream.status === 304;

  const response = bodiless
    ? new NextResponse(null, { status: upstream.status })
    : new NextResponse(await upstream.text(), {
        status: upstream.status,
        headers: { "content-type": upstream.headers.get("content-type") ?? "application/json" },
      });

  if (rotated) setSessionCookies(response, rotated);
  // Session-scoped. Caching one tenant's payload and serving it to another is
  // the failure this hop exists to prevent; the upstream fetch is already
  // no-store, and the browser must be too.
  response.headers.set("Cache-Control", "no-store");
  return response;
}

/**
 * Join path segments against the API origin and return the relative path only
 * if it stays under that origin.
 *
 * The allowlist is applied to this resolved path, not the raw catch-all, so a
 * segment of `..` cannot walk out of an allowed prefix into `auth/refresh`.
 */
function resolveProxyTarget(segments: string[]): string | null {
  if (segments.length === 0) return null;

  for (const segment of segments) {
    if (
      segment === "" ||
      segment === "." ||
      segment === ".." ||
      segment.includes("/") ||
      segment.includes("\\") ||
      segment.includes("%")
    ) {
      return null;
    }
  }

  const joined = segments.join("/");
  const base = `${API_URL.replace(/\/+$/, "")}/`;

  let resolved: URL;
  let api: URL;
  try {
    resolved = new URL(joined, base);
    api = new URL(base);
  } catch {
    return null;
  }

  if (resolved.origin !== api.origin) return null;

  const prefix = api.pathname.replace(/\/+$/, "") || "";
  const pathname = resolved.pathname;
  if (pathname !== prefix && !pathname.startsWith(`${prefix}/`)) return null;

  return pathname.slice(prefix.length).replace(/^\/+/, "");
}

function isAllowed(path: string[], target: string): boolean {
  if (ALLOWED_PATHS.includes(target)) return true;

  const [first] = path;
  return typeof first === "string" && ALLOWED_PREFIXES.includes(first);
}

async function readBody(request: NextRequest): Promise<string | undefined> {
  if (request.method === "GET" || request.method === "DELETE") return undefined;
  const text = await request.text();
  return text.length > 0 ? text : undefined;
}

async function forward(
  request: NextRequest,
  target: string,
  token: string | undefined,
  body: string | undefined,
): Promise<Response> {
  const headers = new Headers();
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  if (token) headers.set("authorization", `Bearer ${token}`);

  return fetch(`${API_URL}/${target}${request.nextUrl.search}`, {
    method: request.method,
    headers,
    body,
    // Every response here is scoped to one tenant's session; caching one would
    // eventually serve it to somebody else.
    cache: "no-store",
  }).catch(
    () =>
      new Response(
        JSON.stringify({
          error: { code: "api_unreachable", message: "The InsideMap API is not reachable." },
        }),
        { status: 503, headers: { "content-type": "application/json" } },
      ),
  );
}

interface RefreshedSession {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

/**
 * Rotations this process has performed, keyed by the token that was spent.
 *
 * Refresh tokens rotate, and the API treats a second presentation of a spent
 * token as theft: it revokes every session the account holds. A console screen
 * fires several requests at once and *all of them carry the same cookie* — the
 * browser only learns the new one when a response sets it. So an access token
 * expiring between two paints means several requests arrive holding the same
 * refresh token, and without this map the second one to reach the API would log
 * the person out of everything. That is not hypothetical: it is what happened
 * the first time this was tested with eight parallel requests.
 *
 * Sharing the promise covers requests that overlap. Keeping the result for a
 * short grace period after it settles covers the ones that arrive a moment
 * later still holding the old cookie — the more common case, and the one an
 * in-flight-only map misses entirely.
 *
 * What this does not cover: a second server instance, which has its own map.
 * The API now keeps a short reuse-grace window on rotation so two instances
 * that spend the same cookie get the same successor. This map is only a
 * same-instance optimisation on top of that.
 */
const RETENTION_MS = 60_000;

/** Bounds memory if many sessions rotate at once. */
const MAX_TRACKED_ROTATIONS = 1_000;

interface Rotation {
  result: Promise<RefreshedSession | null>;
  /** When this entry stops being served and the token must be spent again. */
  expiresAt: number;
}

const rotations = new Map<string, Rotation>();

function refreshSession(refreshToken: string): Promise<RefreshedSession | null> {
  const now = Date.now();
  const existing = rotations.get(refreshToken);
  if (existing && existing.expiresAt > now) return existing.result;

  const result = (async (): Promise<RefreshedSession | null> => {
    try {
      const response = await fetch(`${API_URL}/auth/refresh`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ refreshToken }),
        cache: "no-store",
      });

      if (!response.ok) {
        // A rejected token will be rejected again; forget it now so a later
        // attempt with a genuinely new token is not served this failure.
        rotations.delete(refreshToken);
        return null;
      }

      const { data } = (await response.json()) as { data: RefreshedSession };
      return data;
    } catch {
      rotations.delete(refreshToken);
      return null;
    }
  })();

  prune(now);
  rotations.set(refreshToken, { result, expiresAt: now + RETENTION_MS });
  return result;
}

function prune(now: number): void {
  for (const [token, rotation] of rotations) {
    if (rotation.expiresAt <= now) rotations.delete(token);
  }

  // Still oversized after dropping the expired: evict oldest-first. Map
  // preserves insertion order, so the first key is the least recent.
  while (rotations.size >= MAX_TRACKED_ROTATIONS) {
    const oldest = rotations.keys().next();
    if (oldest.done) break;
    rotations.delete(oldest.value);
  }
}

function unauthenticated(): NextResponse {
  // A status, never a redirect: a `fetch` that follows a 302 to an HTML login
  // page fails as a JSON parse error, which is the least useful possible way to
  // report that a session ended.
  const response = NextResponse.json(
    { error: { code: "unauthenticated", message: "Sign in to continue." } },
    { status: 401 },
  );
  response.headers.set("Cache-Control", "no-store");
  return response;
}

function expired(): NextResponse {
  const response = unauthenticated();
  // The refresh token was rejected, so keeping it only buys a second failure.
  clearSessionCookies(response);
  return response;
}

export const GET: Handler = (request, context) => handle(request, context.params);
export const POST: Handler = (request, context) => handle(request, context.params);
export const PATCH: Handler = (request, context) => handle(request, context.params);
export const DELETE: Handler = (request, context) => handle(request, context.params);
