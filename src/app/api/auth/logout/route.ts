import { NextResponse } from "next/server";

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
}
