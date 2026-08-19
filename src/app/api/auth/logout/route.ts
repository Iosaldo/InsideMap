import { NextResponse } from "next/server";

<<<<<<< HEAD
import { clearSession, readSession } from "@/lib/session";

/**
 * Sign out.
 *
 * The cookie is cleared whatever the upstream call does. A logout that fails
 * because the API is unreachable and leaves the browser holding a live session
 * is the wrong failure mode — the local session goes first, and revoking the
 * refresh token upstream is best-effort on top of that.
 */

const API_URL = process.env.INSIGHTOS_API_URL ?? "http://localhost:3001/api/v1";

export async function POST(): Promise<Response> {
  const session = await readSession();
  await clearSession();

  if (session) {
    try {
      await fetch(`${API_URL}/auth/logout`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken: session.refreshToken }),
        cache: "no-store",
      });
    } catch {
      // Already logged out locally; the token expires on its own upstream.
    }
  }

  return NextResponse.json({ data: { ended: true } });
=======
import { clearSessionCookies } from "@/lib/auth/cookies";
import { API_URL, readSessionCookies } from "@/lib/auth/server";

/**
 * Sign-out.
 *
 * The API call revokes the session server-side so the access token stops being
 * honoured immediately rather than merely being forgotten by this browser. The
 * cookies are cleared whether or not that call succeeds: a local sign-out that
 * fails because the API is down would leave a person looking at a console they
 * believe they have left.
 */
export async function POST(): Promise<NextResponse> {
  const { accessToken } = await readSessionCookies();

  if (accessToken) {
    await fetch(`${API_URL}/auth/logout`, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: "no-store",
    }).catch(() => undefined);
  }

  const response = NextResponse.json({ data: { signedOut: true } }, { status: 200 });
  clearSessionCookies(response);
  return response;
>>>>>>> origin/main
}
