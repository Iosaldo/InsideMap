import { NextResponse, type NextRequest } from "next/server";

import {
  DEFAULT_SIGNED_IN_PATH,
  REFRESH_COOKIE,
  SESSION_COOKIE,
  SIGN_IN_PATH,
  SIGN_UP_PATH,
  readSession,
  signInUrl,
} from "@/lib/auth/session";

/**
 * Route protection for the console.
 *
 * Everything is protected; the exceptions are listed here and nowhere else. The
 * matcher at the bottom is written as an exclusion of static assets rather than
 * an inclusion of app routes, for the same reason the API guards globally: a
 * page added next month is covered because nobody had to remember to cover it.
 *
 * This is the outer of two checks and it is the weaker one — it reads a cookie
 * and looks at an expiry, which is enough to route a person to the right place
 * but proves nothing. The `(app)` layout re-checks server-side, and the API
 * verifies the token on every request. Treating this as the security boundary
 * would be a mistake: it protects *navigation*, not data.
 */

/** Routes reachable without a session, exactly. */
const PUBLIC_PATHS = new Set<string>([
  "/",
  SIGN_IN_PATH,
  SIGN_UP_PATH,
  // Followed from a link, possibly on a device that has never signed in — the
  // token in the URL is the credential, so a session must not be required.
  "/verify-email",
]);

/**
 * Prefixes this middleware does not gate.
 *
 * The three `/api/auth` routes exist to mint or clear a credential, so they
 * cannot require one. `/api/proxy` is different and is listed here for a
 * specific reason: it authenticates its own requests *and* recovers a session
 * whose access token has expired but whose refresh token is still good. Gating
 * it here on the access token alone would reject exactly the requests it exists
 * to rescue — and the API behind it still refuses anything unauthenticated, so
 * nothing is exposed by letting it decide for itself.
 */
const PUBLIC_PREFIXES = [
  "/api/auth/login",
  "/api/auth/signup",
  "/api/auth/verify-email",
  "/api/auth/refresh",
  "/api/auth/logout",
  "/api/proxy",
];

export function middleware(request: NextRequest): NextResponse {
  const { pathname, search } = request.nextUrl;
  const session = readSession(request.cookies.get(SESSION_COOKIE)?.value);

  if (isPublic(pathname)) {
    // Someone already signed in has no business on the sign-in or sign-up
    // forms; send them to the console instead. Note that this fires on a
    // *navigation*: the sign-up page hands over its one-time credentials
    // client-side precisely so that it never re-renders through here and loses
    // them.
    if (session && (pathname === SIGN_IN_PATH || pathname === SIGN_UP_PATH)) {
      return NextResponse.redirect(new URL(DEFAULT_SIGNED_IN_PATH, request.url));
    }
    return NextResponse.next();
  }

  if (session) return NextResponse.next();

  // An expired access token with a refresh cookie still present is a session
  // worth reviving, so the login page is told to try a silent refresh before
  // asking for a password.
  const refreshable = request.cookies.has(REFRESH_COOKIE);

  if (pathname.startsWith("/api/")) {
    // API routes get a status, never a redirect: a fetch that follows a 302 to
    // an HTML login page produces a parse error, which is the least useful
    // possible way to report "your session ended".
    return NextResponse.json(
      { error: { code: "unauthenticated", message: "Sign in to continue", refreshable } },
      { status: 401 },
    );
  }

  const destination = new URL(signInUrl(`${pathname}${search}`), request.url);
  if (refreshable) destination.searchParams.set("resume", "1");

  return NextResponse.redirect(destination);
}

function isPublic(pathname: string): boolean {
  if (PUBLIC_PATHS.has(pathname)) return true;
  return PUBLIC_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

export const config = {
  /**
   * Everything except Next's own asset routes and static files. Written as a
   * negative lookahead so that a new page is covered by default; an allowlist
   * of protected routes would leave every future page unprotected until someone
   * remembered to add it.
   */
  matcher: ["/((?!_next/static|_next/image|favicon.ico|robots.txt|sitemap.xml|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|woff|woff2)$).*)"],
};
