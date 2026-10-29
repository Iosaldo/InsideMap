import "server-only";

import type { NextResponse } from "next/server";

import { REFRESH_COOKIE, REFRESH_MAX_AGE_SECONDS, SESSION_COOKIE } from "@/lib/auth/session";

/**
 * Cookie policy, in one place.
 *
 * `httpOnly` keeps the tokens out of reach of any script on the page.
 * `sameSite: lax` blocks the cross-site POST that would otherwise carry the
 * cookie into a request the user did not make, while still letting a normal
 * link into the console arrive signed in. `secure` is on everywhere except
 * local development, where there is no TLS to be secure over.
 */

const isProduction = process.env.NODE_ENV === "production";

interface TokenPair {
  accessToken: string;
  refreshToken: string;
  /** Access-token lifetime in seconds, as reported by the API. */
  expiresIn: number;
}

export function setSessionCookies(response: NextResponse, tokens: TokenPair): void {
  response.cookies.set({
    name: SESSION_COOKIE,
    value: tokens.accessToken,
    httpOnly: true,
    sameSite: "lax",
    secure: isProduction,
    path: "/",
    // Kept for the refresh lifetime, not the access-token lifetime.
    //
    // `readSession` treats an expired JWT as no session, so this does not
    // extend access. What it extends is *visibility*: the refresh cookie is
    // scoped to `/api` and never arrives on a page navigation. Middleware
    // therefore needs the expired access JWT still sitting on `/` as the
    // signal that a silent resume is worth trying. `expiresIn + 60` dropped
    // that signal about a minute after the JWT died, and the person was asked
    // for a password while a valid refresh token was still stored.
    maxAge: REFRESH_MAX_AGE_SECONDS,
  });

  response.cookies.set({
    name: REFRESH_COOKIE,
    value: tokens.refreshToken,
    httpOnly: true,
    sameSite: "lax",
    secure: isProduction,
    /**
     * Scoped to the API routes that need it — `/api/auth` mints and rotates it,
     * `/api/proxy` spends it when an access token expires mid-session — so it is
     * not attached to page navigations or to anything else the console requests.
     *
     * Narrower than this does not work: a cookie scoped to `/api/auth` alone is
     * simply not sent to the proxy, which would then have no way to recover a
     * session and would sign people out every fifteen minutes.
     */
    path: "/api",
    maxAge: REFRESH_MAX_AGE_SECONDS,
  });
}

export function clearSessionCookies(response: NextResponse): void {
  const flags = {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: isProduction,
  };
  response.cookies.set({ name: SESSION_COOKIE, value: "", ...flags, path: "/", maxAge: 0 });
  response.cookies.set({ name: REFRESH_COOKIE, value: "", ...flags, path: "/api", maxAge: 0 });
}
