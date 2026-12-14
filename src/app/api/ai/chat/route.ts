import { NextResponse } from "next/server";

import { API_URL, readSessionCookies } from "@/lib/auth/server";

/**
 * Streams Katta's reply without putting the session token in the browser.
 *
 * The API speaks Server-Sent Events. This hop attaches the cookie as a bearer
 * token and forwards the body unchanged, so tokens arrive as the model writes
 * them instead of waiting for a finished paragraph.
 */

export async function POST(request: Request): Promise<Response> {
  const { accessToken } = await readSessionCookies();
  if (!accessToken) {
    return NextResponse.json(
      { error: { code: "unauthenticated", message: "Sign in to continue." } },
      { status: 401 },
    );
  }

  const body = await request.text();
  let upstream: Response;
  try {
    upstream = await fetch(`${API_URL}/ai/chat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body,
      cache: "no-store",
    });
  } catch {
    return NextResponse.json(
      {
        error: {
          code: "api_unreachable",
          message: "Katta could not reach the InsideMap API.",
        },
      },
      { status: 503 },
    );
  }

  if (!upstream.ok || !upstream.body) {
    const text = await upstream.text();
    return new NextResponse(text || JSON.stringify({ error: { message: "Katta is unavailable." } }), {
      status: upstream.status,
      headers: { "Content-Type": upstream.headers.get("content-type") ?? "application/json" },
    });
  }

  return new Response(upstream.body, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
