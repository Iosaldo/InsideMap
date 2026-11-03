/**
 * Session handling for the console.
 *
 * The tokens live in httpOnly cookies set by the route handlers under
 * `/api/auth`, never in `localStorage` and never in a variable a component can
 * reach. That is the difference between a cross-site scripting bug that defaces
 * a page and one that walks away with a session.
 *
 * Everything here treats the access token as *opaque evidence of a session*,
 * not as proof of anything. The console reads its expiry to decide whether to
 * bother making a request; the API verifies the signature and re-reads the
 * membership on every call. A claim decoded here is never used to decide what a
 * person may do — see `src/lib/auth/permissions.ts` for how the UI asks.
 */

/**
 * Mirrors the API's floor, for telling someone the rule before they submit.
 *
 * The API owns it and enforces it; this copy exists so the form can say what is
 * required rather than only reporting a rejection afterwards. If the two ever
 * disagree, the API wins and the form is simply out of date.
 */
export const MIN_PASSWORD_LENGTH = 12;

export const SESSION_COOKIE = "insightos_session";
export const REFRESH_COOKIE = "insightos_refresh";

/**
 * Matches the API's default refresh TTL of 30 days.
 *
 * The access JWT itself expires in minutes. The cookie that *holds* it is kept
 * for this long so middleware can still see an expired token on a page
 * navigation — the refresh cookie is scoped to `/api` and is not sent there —
 * and send the person through a silent resume instead of the password form.
 */
export const REFRESH_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;

/** Where to send someone after signing in, when they did not ask for a page. */
export const DEFAULT_SIGNED_IN_PATH = "/dashboard";
export const SIGN_IN_PATH = "/login";
export const SIGN_UP_PATH = "/signup";

export interface SessionClaims {
  /** User id. */
  sub: string;
  /** Organization the session is acting in. */
  org: string;
  /** Session id. */
  sid: string;
  role: string;
  /** Expiry, epoch seconds. */
  exp: number;
}

/**
 * Reads the claims out of an access token **without verifying it**.
 *
 * Deliberately unverified: the signing key belongs to the API and must not be
 * copied into the web tier to check something the API is going to check again
 * anyway. A forged token gets a person past this function and no further — the
 * first API call rejects it.
 */
export function decodeAccessToken(token: string): SessionClaims | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;

  try {
    const payload = base64UrlDecode(parts[1]!);
    const claims = JSON.parse(payload) as Partial<SessionClaims>;

    if (typeof claims.sub !== "string" || typeof claims.org !== "string") return null;
    if (typeof claims.sid !== "string" || typeof claims.exp !== "number") return null;

    return {
      sub: claims.sub,
      org: claims.org,
      sid: claims.sid,
      role: typeof claims.role === "string" ? claims.role : "viewer",
      exp: claims.exp,
    };
  } catch {
    return null;
  }
}

/**
 * True when the token still has useful life left.
 *
 * The skew is subtracted rather than added: a token that expires in two seconds
 * is treated as already gone, so the console refreshes instead of firing a
 * request that will land after expiry.
 */
export function isLive(claims: SessionClaims, now: number = Date.now(), skewSeconds = 10): boolean {
  return claims.exp * 1000 - skewSeconds * 1000 > now;
}

export function readSession(token: string | undefined, now: number = Date.now()): SessionClaims | null {
  if (!token) return null;
  const claims = decodeAccessToken(token);
  if (!claims || !isLive(claims, now)) return null;
  return claims;
}

/**
 * Builds the sign-in URL, preserving where the person was going.
 *
 * Only same-origin paths are carried through. A `next` parameter that accepts
 * an absolute URL is an open redirect, and an open redirect on a login page is
 * a phishing primitive: sign in here, get bounced somewhere else that asks
 * again.
 */
export function signInUrl(intendedPath?: string, options?: { resume?: boolean }): string {
  const params = new URLSearchParams();
  if (intendedPath && isSafeRedirect(intendedPath)) {
    params.set("next", intendedPath);
  }
  if (options?.resume) params.set("resume", "1");
  const query = params.toString();
  return query ? `${SIGN_IN_PATH}?${query}` : SIGN_IN_PATH;
}

export function isSafeRedirect(path: string): boolean {
  // Must be a root-relative path, and must not start a scheme-relative URL
  // (`//evil.example`) or carry a backslash Windows browsers normalise to one.
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\") || path.includes("://")) {
    return false;
  }

  const pathname = path.split("?")[0] ?? path;
  // Sending someone back to an auth screen after they signed in is a loop, not
  // a destination. The marketing home is public and would only bounce them
  // onward to the console anyway.
  if (pathname === "/" || pathname === SIGN_IN_PATH || pathname === SIGN_UP_PATH) return false;
  if (pathname.startsWith(`${SIGN_IN_PATH}/`) || pathname.startsWith(`${SIGN_UP_PATH}/`)) return false;
  if (
    pathname === "/verify-email" ||
    pathname === "/forgot-password" ||
    pathname === "/reset-password"
  ) {
    return false;
  }

  return true;
}

export function safeRedirect(path: string | null | undefined): string {
  return path && isSafeRedirect(path) ? path : DEFAULT_SIGNED_IN_PATH;
}

/**
 * Console path a notification (or similar API-supplied link) may send the
 * browser to. Absolute URLs, `javascript:`, and auth screens are dropped so a
 * compromised or buggy payload cannot navigate the console off-origin.
 */
export function safeNotificationHref(href: string | null | undefined): string | null {
  if (!href) return null;
  return isSafeRedirect(href) ? href : null;
}

function base64UrlDecode(value: string): string {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");

  // `atob` exists in both the edge runtime the middleware runs in and in Node,
  // which is what lets this module be shared by middleware, route handlers and
  // server components.
  const binary = atob(padded);
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}
