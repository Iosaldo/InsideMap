import { NextResponse } from "next/server";
import { z } from "zod";

import { setSessionCookies } from "@/lib/auth/cookies";
import { readSession } from "@/lib/auth/session";

/**
 * Turns tokens the API already issued into httpOnly cookies.
 *
 * The one caller is the OAuth callback screen. The provider round trip ends at
 * the API, which redirects the browser back to `/login/callback` with the
 * session in the URL fragment — a fragment because, unlike a query string, it
 * never reaches a server and so cannot land in an access log, in the `Referer`
 * of the next request, or in browser history.
 *
 * The fragment is readable by script, though, which is exactly why it is
 * exchanged here immediately: this hop puts the tokens into httpOnly cookies and
 * the page then wipes the fragment, so the window in which any script on the
 * page could read them is one function call wide.
 *
 * On accepting tokens from the client: a forged one buys nothing. The API signs
 * these and verifies the signature on every call, so a token this route did not
 * mint fails on the caller's very next request. The check below is not a
 * security boundary — it exists so that an unusable token is refused here,
 * where the person can be told to sign in again, rather than becoming a cookie
 * that produces a confusing 401 on the next page.
 */

const bodySchema = z.object({
  accessToken: z.string().min(1).max(4_096),
  refreshToken: z.string().min(1).max(4_096),
  expiresIn: z.coerce.number().int().positive().max(60 * 60 * 24),
});

export async function POST(request: Request): Promise<NextResponse> {
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));

  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "validation_failed", message: "The sign-in response was not usable." } },
      { status: 400 },
    );
  }

  // Decoded, not verified — the signing key belongs to the API and must not be
  // copied into the web tier. This only establishes that the value is a live
  // session token in shape and expiry.
  const claims = readSession(parsed.data.accessToken);

  if (!claims) {
    return NextResponse.json(
      {
        error: {
          code: "unauthenticated",
          message: "That sign-in could not be completed.",
          detail: "The session had already expired. Start again.",
        },
      },
      { status: 401 },
    );
  }

  const response = NextResponse.json({ data: { established: true } }, { status: 200 });
  setSessionCookies(response, parsed.data);
  return response;
}
