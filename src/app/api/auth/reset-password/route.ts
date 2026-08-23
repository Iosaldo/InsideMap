import { NextResponse } from "next/server";
import { z } from "zod";

import { clearSessionCookies } from "@/lib/auth/cookies";
import { API_URL } from "@/lib/auth/server";
import { MIN_PASSWORD_LENGTH } from "@/lib/auth/session";

/**
 * Redeeming a reset link, proxied.
 *
 * Two things happen here beyond forwarding. The password floor is checked
 * before the round trip, because it is a rule the person can act on immediately
 * and there is no reason to make them wait for the API to say so. And on
 * success every cookie this browser holds is cleared: the API has just revoked
 * every session for the account, so any cookie still sitting here is already
 * dead and would only produce a confusing 401 on the next page.
 */

const bodySchema = z.object({
  token: z.string().min(1).max(512),
  password: z.string().min(MIN_PASSWORD_LENGTH).max(512),
});

interface ErrorEnvelope {
  error?: { code?: string; message?: string; detail?: string; requestId?: string };
}

export async function POST(request: Request): Promise<NextResponse> {
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));

  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "validation_failed",
          message: "That password cannot be used.",
          detail: `Choose one of at least ${MIN_PASSWORD_LENGTH} characters.`,
        },
      },
      { status: 422 },
    );
  }

  let upstream: Response;
  try {
    upstream = await fetch(`${API_URL}/auth/reset-password`, {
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
          detail: "Your password was not changed. Check that the API is running.",
        },
      },
      { status: 503 },
    );
  }

  if (!upstream.ok) {
    const body = (await upstream.json().catch(() => ({}))) as ErrorEnvelope;
    return NextResponse.json(
      {
        error: {
          code: body.error?.code ?? "invalid_verification_token",
          // Passed through unchanged: the API answers every rejection the same
          // way on purpose, and rewording it here could reintroduce the
          // distinction it is avoiding.
          message: body.error?.message ?? "This reset link is not valid.",
          detail: body.error?.detail,
          requestId: body.error?.requestId,
        },
      },
      { status: upstream.status },
    );
  }

  const response = NextResponse.json({ data: { reset: true } }, { status: 200 });
  clearSessionCookies(response);
  return response;
}
