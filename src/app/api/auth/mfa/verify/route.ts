import { NextResponse } from "next/server";
import { z } from "zod";

import { clearSessionCookies, setSessionCookies } from "@/lib/auth/cookies";
import { API_URL } from "@/lib/auth/server";

/**
 * Completes the MFA challenge from `/api/auth/login`.
 *
 * Tokens become cookies here, same as password sign-in: the browser never
 * holds a session token, and the challenge token is spent in this request.
 */

const bodySchema = z.object({
  mfaToken: z.string().min(1),
  code: z.string().min(1).max(32),
});

interface SessionEnvelope {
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
      { error: { code: "validation_failed", message: "Enter the verification code." } },
      { status: 400 },
    );
  }

  let upstream: Response;
  try {
    upstream = await fetch(`${API_URL}/auth/mfa/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(parsed.data),
      cache: "no-store",
    });
  } catch {
    return NextResponse.json(
      {
        error: {
          code: "api_unreachable",
          message: "The InsideMap API is not reachable.",
          detail: "The verification code could not be checked.",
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
          message: body.error?.message ?? "The verification code is not valid.",
          detail: body.error?.detail,
        },
      },
      { status: upstream.status },
    );
    clearSessionCookies(response);
    return response;
  }

  const { data } = (await upstream.json()) as SessionEnvelope;
  const response = NextResponse.json({ data: { profile: data.profile } }, { status: 200 });
  setSessionCookies(response, data);
  return response;
}
