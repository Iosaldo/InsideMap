import "server-only";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import {
  REFRESH_COOKIE,
  SESSION_COOKIE,
  decodeAccessToken,
  readSession,
  signInUrl,
  type SessionClaims,
} from "@/lib/auth/session";

/**
 * Server-side session access.
 *
 * Imported only by server components, the `(app)` layout and the route handlers
 * under `/api/auth`. `server-only` makes that a build error rather than a code
 * review question — a client bundle that pulls this in would ship the cookie
 * names and the API base URL to the browser along with it.
 */

/** Where the console reaches the API from the server. Never sent to the browser. */
export const API_URL =
  process.env.INSIGHTOS_API_URL ?? process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000/api/v1";

export interface SessionCookies {
  accessToken: string | undefined;
  refreshToken: string | undefined;
}

export async function readSessionCookies(): Promise<SessionCookies> {
  const store = await cookies();
  return {
    accessToken: store.get(SESSION_COOKIE)?.value,
    refreshToken: store.get(REFRESH_COOKIE)?.value,
  };
}

export async function getSession(): Promise<SessionClaims | null> {
  const { accessToken } = await readSessionCookies();
  return readSession(accessToken);
}

/**
 * The gate every protected page passes through.
 *
 * The middleware already redirected anyone without a session, so reaching this
 * with no cookie means the middleware was bypassed or the token expired between
 * the two checks. Either way the answer is the same, and having the check here
 * as well means a route that somehow escapes the matcher still cannot render.
 */
export async function requireSession(intendedPath?: string): Promise<SessionClaims> {
  const { accessToken } = await readSessionCookies();
  const session = readSession(accessToken);
  if (session) return session;
  redirect(signInUrl(intendedPath, { resume: decodeAccessToken(accessToken ?? "") !== null }));
}

/**
 * Calls the API with the caller's session attached.
 *
 * The access token is read from the cookie on the server and put on the
 * Authorization header there, so it never has to exist in the browser's
 * JavaScript context for a request to be authenticated.
 */
export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const { accessToken } = await readSessionCookies();

  return fetch(`${API_URL}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      ...init.headers,
    },
    // The API is the source of truth for operational data; caching a response
    // that is scoped to one tenant's session is how one tenant ends up served
    // another's dashboard.
    cache: "no-store",
  });
}
