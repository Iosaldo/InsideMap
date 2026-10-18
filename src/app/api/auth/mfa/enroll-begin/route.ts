import { NextResponse } from "next/server";
import { z } from "zod";

import { API_URL } from "@/lib/auth/server";

const bodySchema = z.object({
  mfaToken: z.string().min(1),
});

interface ErrorEnvelope {
  error?: { code?: string; message?: string; detail?: string };
}

export async function POST(request: Request): Promise<NextResponse> {
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));

  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "validation_failed", message: "Sign in again to set up a second factor." } },
      { status: 400 },
    );
  }

  let upstream: Response;
  try {
    upstream = await fetch(`${API_URL}/auth/mfa/enroll-begin`, {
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
        },
      },
      { status: 503 },
    );
  }

  const payload = await upstream.json().catch(() => ({}));
  if (!upstream.ok) {
    const body = payload as ErrorEnvelope;
    return NextResponse.json(
      {
        error: {
          code: body.error?.code ?? "unauthenticated",
          message: body.error?.message ?? "Enrolment could not start.",
          detail: body.error?.detail,
        },
      },
      { status: upstream.status },
    );
  }

  return NextResponse.json(payload, { status: 200 });
}
