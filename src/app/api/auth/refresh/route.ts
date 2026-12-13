import { cookies } from "next/headers";
import { NextResponse } from "next/server";

import { clearSessionCookies, setSessionCookies } from "@/lib/auth/cookies";
import { rotateRefreshToken } from "@/lib/auth/rotate-session";
import { API_URL } from "@/lib/auth/server";
import { REFRESH_COOKIE } from "@/lib/auth/session";

/**
 * Silent re-authentication.
 *
 * The refresh token is read from its httpOnly cookie here; the browser never
 * sees it and cannot send it anywhere else. A refusal clears both cookies,
 * because a refresh token the API rejects is either expired or revoked, and in
 * both cases holding onto it only produces a second failure later.
 *
 * Rotation is shared with the proxy: a login-page resume and a burst of
 * `/api/proxy` calls otherwise spend the same cookie twice, which the API
 * treats as theft.
 */
export async function POST(): Promise<NextResponse> {
  const store = await cookies();
  const refreshToken = store.get(REFRESH_COOKIE)?.value;

  if (!refreshToken) {
    return NextResponse.json(
      { error: { code: "unauthenticated", message: "No session to resume." } },
      { status: 401 },
    );
  }

  const rotation = await rotateRefreshToken(API_URL, refreshToken);

  if (!rotation.ok) {
    if (rotation.reason === "unreachable") {
      return NextResponse.json(
        { error: { code: "api_unreachable", message: "The InsideMap API is not reachable." } },
        { status: 503 },
      );
    }

    const response = NextResponse.json(
      { error: { code: "unauthenticated", message: "The session has ended. Sign in again." } },
      { status: 401 },
    );
    clearSessionCookies(response);
    return response;
  }

  const response = NextResponse.json({ data: { profile: rotation.session.profile } }, { status: 200 });
  setSessionCookies(response, rotation.session);
  return response;
}
