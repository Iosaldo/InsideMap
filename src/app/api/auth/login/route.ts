import { NextResponse, type NextRequest } from "next/server";

import { writeSession } from "@/lib/session";

/**
 * Sign in.
 *
 * The browser posts credentials here, this handler exchanges them upstream, and
 * the resulting tokens are stored in an httpOnly cookie. Nothing but the user's
 * display fields travels back to the page — the access and refresh tokens never
 * exist in a context client script can read.
 */

const API_URL = process.env.INSIGHTOS_API_URL ?? "http://localhost:3001/api/v1";

export async function POST(request: NextRequest): Promise<Response> {
  let body: { email?: unknown; password?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return problem(400, "invalid_request", "Send an email and a password.");
  }

  if (typeof body.email !== "string" || typeof body.password !== "string") {
    return problem(400, "invalid_request", "Send an email and a password.");
  }

  let upstream: Response;
  try {
    upstream = await fetch(`${API_URL}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: body.email, password: body.password }),
      cache: "no-store",
    });
  } catch {
    return problem(502, "upstream_unavailable", "The platform API is unreachable.");
  }

  const payload = (await upstream.json().catch(() => null)) as {
    data?: {
      accessToken: string;
      refreshToken: string;
      expiresInSeconds: number;
      user: {
        id: string;
        email: string;
        name: string;
        role: string;
        organizationId: string;
        permissions: string[];
      };
    };
    error?: { code?: string; message?: string; detail?: string };
  } | null;

  if (!upstream.ok || !payload?.data) {
    // The upstream message is relayed verbatim. It is deliberately identical for
    // a wrong password and an unknown account, and rewording it here would risk
    // reintroducing the distinction the API went to trouble to remove.
    return problem(
      upstream.status,
      payload?.error?.code ?? "unauthenticated",
      payload?.error?.message ?? "Email or password is incorrect.",
    );
  }

  const { accessToken, refreshToken, expiresInSeconds, user } = payload.data;

  await writeSession({
    accessToken,
    refreshToken,
    // Rotated a little early, so a request is not sent with a token that expires
    // in flight.
    accessExpiresAt: Date.now() + Math.max(0, expiresInSeconds - 30) * 1000,
    user,
  });

  return NextResponse.json({ data: { user } });
}

function problem(status: number, code: string, message: string): Response {
  return NextResponse.json({ error: { code, message, requestId: "unknown" } }, { status });
}
