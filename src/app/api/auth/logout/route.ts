import { NextResponse } from "next/server";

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
}
