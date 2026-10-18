import "server-only";

import type { NextResponse } from "next/server";

import { REFRESH_COOKIE, SESSION_COOKIE } from "@/lib/auth/session";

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

/** Refresh cookie lifetime. Matches the API's default refresh TTL of 30 days. */
const REFRESH_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;

export function setSessionCookies(response: NextResponse, tokens: TokenPair): void {
  response.cookies.set({
    name: SESSION_COOKIE,
    value: tokens.accessToken,
    httpOnly: true,
    sameSite: "lax",
    secure: isProduction,
    path: "/",
    // Deliberately outlives the token itself by a little: an expired cookie is
    // indistinguishable from no session, and the console can do better than
    // asking for a password when it holds a refresh token that still works.
    maxAge: tokens.expiresIn + 60,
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
