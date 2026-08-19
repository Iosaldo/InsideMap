import { NextResponse } from "next/server";
import { z } from "zod";

import { clearSessionCookies, setSessionCookies } from "@/lib/auth/cookies";
import { API_URL } from "@/lib/auth/server";

/**
 * Registration, proxied.
 *
 * Same shape as sign-in and for the same reason: the API's tokens become
 * httpOnly cookies on this hop, so nothing that can resume a session is ever
 * readable by script on the page.
 *
 * What comes back in the body is deliberately different. The API key, the
 * webhook secret and the verification token exist exactly once, and the console
 * has to show them — so they are returned here rather than being quietly
 * dropped, and the screen is responsible for making that visible.
 */

const bodySchema = z.object({
  organizationName: z.string().trim().min(2).max(120),
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().email(),
  // Length is checked by the API, which owns the rule. Repeating the number
  // here would create a second place to change it.
  password: z.string().min(1),
});

interface SignupEnvelope {
  data: {
    accessToken: string;
    refreshToken: string;
    expiresIn: number;
    profile: unknown;
    organization: unknown;
    apiKey: { prefix: string; plaintext: string; scopes: string[] };
    webhookSecret: string;
    emailVerification: { token: string; expiresAt: number };
  };
}

interface ErrorEnvelope {
  error?: { code?: string; message?: string; detail?: string };
}

export async function POST(request: Request): Promise<NextResponse> {
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));

  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "validation_failed",
          message: "Fill in every field to create an account.",
          detail: parsed.error.issues.map((issue) => issue.path.join(".")).join(", "),
        },
      },
      { status: 400 },
    );
  }

  let upstream: Response;
  try {
    upstream = await fetch(`${API_URL}/auth/signup`, {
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
          message: "The InsightOS API is not reachable.",
          detail: "No account was created. Check that the API is running and try again.",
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
          code: body.error?.code ?? "signup_failed",
          message: body.error?.message ?? "The account could not be created.",
          detail: body.error?.detail,
        },
      },
      { status: upstream.status },
    );
    // A failed signup must not leave a half-session behind.
    clearSessionCookies(response);
    return response;
  }

  const { data } = (await upstream.json()) as SignupEnvelope;

  const response = NextResponse.json(
    {
      data: {
        profile: data.profile,
        organization: data.organization,
        // Shown once and never again — the API stores only a digest.
        apiKey: { prefix: data.apiKey.prefix, plaintext: data.apiKey.plaintext },
        webhookSecret: data.webhookSecret,
        emailVerification: data.emailVerification,
      },
    },
    { status: 201 },
  );

  setSessionCookies(response, data);
  return response;
}
