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
    // Scoped to the endpoints that use it, so it is not attached to every
    // request the console makes.
    path: "/api/auth",
    maxAge: REFRESH_MAX_AGE_SECONDS,
  });
}

export function clearSessionCookies(response: NextResponse): void {
  response.cookies.set({ name: SESSION_COOKIE, value: "", httpOnly: true, path: "/", maxAge: 0 });
  response.cookies.set({ name: REFRESH_COOKIE, value: "", httpOnly: true, path: "/api/auth", maxAge: 0 });
}
