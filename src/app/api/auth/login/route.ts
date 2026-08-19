<<<<<<< HEAD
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
=======
import { NextResponse } from "next/server";
import { z } from "zod";

import { clearSessionCookies, setSessionCookies } from "@/lib/auth/cookies";
import { API_URL } from "@/lib/auth/server";

/**
 * Sign-in, proxied.
 *
 * The browser posts here rather than to the API directly, so that the tokens
 * the API returns are turned into httpOnly cookies on this hop and never enter
 * the page's JavaScript context. The profile comes back in the response body
 * because it is not a credential — it is what the console renders.
 */

const bodySchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1),
  organizationId: z.string().trim().min(1).optional(),
});

interface LoginEnvelope {
  data: {
    accessToken: string;
    refreshToken: string;
    expiresIn: number;
    profile: unknown;
  };
}

interface ErrorEnvelope {
  error?: { code?: string; message?: string; detail?: string };
}

export async function POST(request: Request): Promise<NextResponse> {
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));

  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "validation_failed", message: "Enter an email address and password." } },
      { status: 400 },
    );
>>>>>>> origin/main
  }

  let upstream: Response;
  try {
    upstream = await fetch(`${API_URL}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
<<<<<<< HEAD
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
=======
      body: JSON.stringify(parsed.data),
      cache: "no-store",
    });
  } catch {
    // A console that says "wrong password" when the API is simply unreachable
    // sends people to reset a password that was never the problem.
    return NextResponse.json(
      {
        error: {
          code: "api_unreachable",
          message: "The InsightOS API is not reachable.",
          detail: "Sign-in could not be attempted. Check that the API is running.",
        },
      },
      { status: 503 },
    );
  }

  if (!upstream.ok) {
    const body = (await upstream.json().catch(() => ({}))) as ErrorEnvelope;
    const response = NextResponse.json(
      {
        error: {
          code: body.error?.code ?? "unauthenticated",
          // The API's wording is deliberately uniform across "no such account"
          // and "wrong password"; it is passed through unchanged rather than
          // being helpfully expanded here.
          message: body.error?.message ?? "Email or password is incorrect.",
          detail: body.error?.detail,
        },
      },
      { status: upstream.status },
    );
    // A failed sign-in must not leave a half-session behind.
    clearSessionCookies(response);
    return response;
  }

  const { data } = (await upstream.json()) as LoginEnvelope;

  const response = NextResponse.json({ data: { profile: data.profile } }, { status: 200 });
  setSessionCookies(response, data);
  return response;
>>>>>>> origin/main
}
