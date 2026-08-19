import { cookies } from "next/headers";
import { NextResponse } from "next/server";

import { clearSessionCookies, setSessionCookies } from "@/lib/auth/cookies";
import { API_URL } from "@/lib/auth/server";
import { REFRESH_COOKIE } from "@/lib/auth/session";

/**
 * Silent re-authentication.
 *
 * The refresh token is read from its httpOnly cookie here; the browser never
 * sees it and cannot send it anywhere else. A refusal clears both cookies,
 * because a refresh token the API rejects is either expired or revoked, and in
 * both cases holding onto it only produces a second failure later.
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

  let upstream: Response;
  try {
    upstream = await fetch(`${API_URL}/auth/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken }),
      cache: "no-store",
    });
  } catch {
    return NextResponse.json(
      { error: { code: "api_unreachable", message: "The InsightOS API is not reachable." } },
      { status: 503 },
    );
  }

  if (!upstream.ok) {
    const response = NextResponse.json(
      { error: { code: "unauthenticated", message: "The session has ended. Sign in again." } },
      { status: 401 },
    );
    clearSessionCookies(response);
    return response;
  }

  const { data } = (await upstream.json()) as {
    data: { accessToken: string; refreshToken: string; expiresIn: number; profile: unknown };
  };

  const response = NextResponse.json({ data: { profile: data.profile } }, { status: 200 });
  setSessionCookies(response, data);
  return response;
}
