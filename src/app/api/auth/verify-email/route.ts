import { NextResponse } from "next/server";
import { z } from "zod";

import { API_URL } from "@/lib/auth/server";

/**
 * Redeems a verification token against the API.
 *
 * Proxied like the rest of `/api/auth` for one reason: it keeps `API_URL` — and
 * therefore the API's address — on the server. No session is involved; the
 * token is the credential, which is why this works on a device that has never
 * signed in.
 */

const bodySchema = z.object({ token: z.string().min(1).max(512) });

export async function POST(request: Request): Promise<NextResponse> {
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));

  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "validation_failed", message: "This link is missing its token." } },
      { status: 400 },
    );
  }

  let upstream: Response;
  try {
    upstream = await fetch(`${API_URL}/auth/verify-email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(parsed.data),
      cache: "no-store",
    });
  } catch {
    return NextResponse.json(
      { error: { code: "api_unreachable", message: "The InsideMap API is not reachable." } },
      { status: 503 },
    );
  }

  const body = (await upstream.json().catch(() => ({}))) as unknown;
  return NextResponse.json(body, { status: upstream.status });
}
