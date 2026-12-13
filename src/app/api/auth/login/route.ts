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
  email: z.string().trim().pipe(z.email()),
  password: z.string().min(1),
  organizationId: z.string().trim().min(1).optional(),
});

interface LoginEnvelope {
  data:
    | {
        status: "authenticated";
        accessToken: string;
        refreshToken: string;
        expiresIn: number;
        profile: unknown;
      }
    | {
        status: "mfa_required" | "mfa_enrollment_required";
        mfaToken: string;
        expiresIn: number;
      }
    | {
        status: "email_verification_required";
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
  }

  let upstream: Response;
  try {
    upstream = await fetch(`${API_URL}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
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
          message: "The InsideMap API is not reachable.",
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

  if (data.status === "email_verification_required") {
    const response = NextResponse.json(
      { data: { status: "email_verification_required" as const } },
      { status: 200 },
    );
    clearSessionCookies(response);
    return response;
  }

  if (data.status !== "authenticated") {
    const response = NextResponse.json(
      { data: { status: data.status, mfaToken: data.mfaToken, expiresIn: data.expiresIn } },
      { status: 200 },
    );
    clearSessionCookies(response);
    return response;
  }

  const response = NextResponse.json(
    { data: { status: "authenticated" as const, profile: data.profile } },
    { status: 200 },
  );
  setSessionCookies(response, data);
  return response;
}
