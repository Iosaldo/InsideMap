import { NextResponse } from "next/server";
import { z } from "zod";

import { API_URL } from "@/lib/auth/server";

/**
 * Asking for a password reset link, proxied.
 *
 * The API answers identically whether or not the address has an account, and
 * this hop must not undo that. So it does not validate the address shape and
 * reject early, it does not translate an upstream failure into a different
 * status, and it passes the body through untouched — any of those would let a
 * caller tell a known address from an unknown one by the response alone, which
 * is exactly the enumeration the API is careful to prevent.
 */

const bodySchema = z.object({
  email: z.string().max(320),
});

/** The uniform answer, used for every outcome this route can produce. */
const UNIFORM = { data: { delivered: false } };

export async function POST(request: Request): Promise<NextResponse> {
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));

  // Not a 400: a validation error here would distinguish "not an address" from
  // "no such account", which is the same disclosure by another route.
  if (!parsed.success) return NextResponse.json(UNIFORM, { status: 200 });

  let upstream: Response;
  try {
    upstream = await fetch(`${API_URL}/auth/forgot-password`, {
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
          detail: "No reset link could be requested. Check that the API is running.",
        },
      },
      { status: 503 },
    );
  }

  // A rate limit is the one refusal worth passing through: it is about the
  // caller, not about the address, and hiding it would leave someone retrying
  // into a wall with no explanation.
  if (upstream.status === 429) {
    const body = await upstream.json().catch(() => ({}));
    return NextResponse.json(body, { status: 429 });
  }

  if (!upstream.ok) return NextResponse.json(UNIFORM, { status: 200 });

  const body = (await upstream.json().catch(() => ({}))) as {
    data?: { delivered?: boolean };
  };

  // Pass through `delivered` only. The API's contract is that the token never
  // appears in HTTP; this hop must not become the place a regression leaks it
  // to the browser.
  return NextResponse.json(
    { data: { delivered: body.data?.delivered === true } },
    { status: 200 },
  );
}
