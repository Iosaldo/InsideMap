import "server-only";

import { cookies } from "next/headers";

/**
 * The console's session, held server-side.
 *
 * Tokens live in an httpOnly cookie and are attached to upstream requests by the
 * proxy. Client script cannot read them, which is the point: a session in
 * `localStorage` is a session any injected script can take, and this application
 * renders operator-supplied strings all over its interface.
 *
 * The refresh token in particular must never reach the browser. It is the only
 * credential here with a long life, and therefore the only one worth stealing.
 */

const COOKIE = "insightos_session";

export interface StoredSession {
  accessToken: string;
  refreshToken: string;
  /** Epoch ms after which the access token needs rotating. */
  accessExpiresAt: number;
  user: {
    id: string;
    email: string;
    name: string;
    role: string;
    organizationId: string;
    permissions: string[];
  };
}

export async function readSession(): Promise<StoredSession | null> {
  const raw = (await cookies()).get(COOKIE)?.value;
  if (!raw) return null;

  try {
    return JSON.parse(raw) as StoredSession;
  } catch {
    // A malformed cookie is treated as no session rather than an error: the
    // recoverable outcome is a login screen, not a broken application.
    return null;
  }
}

export async function writeSession(session: StoredSession): Promise<void> {
  (await cookies()).set(COOKIE, JSON.stringify(session), {
    httpOnly: true,
    sameSite: "lax",
    // Secure in production only, so the console still works over plain HTTP on
    // a developer's machine.
    secure: process.env.NODE_ENV === "production",
    path: "/",
    // Matched to the backend's refresh lifetime. A cookie outliving the token it
    // carries produces a session that looks live and fails on first use.
    maxAge: 60 * 60 * 24 * 30,
  });
}

export async function clearSession(): Promise<void> {
  (await cookies()).delete(COOKIE);
}

/** The cookie name, for the middleware — which cannot import `server-only`. */
export const SESSION_COOKIE = COOKIE;
