import { NextResponse, type NextRequest } from "next/server";

<<<<<<< HEAD
import { SESSION_COOKIE } from "@/lib/session";

/**
 * Sends signed-out visitors to the sign-in page.
 *
 * Only when the console is pointed at a real API — against the bundled dataset
 * there is no session to have, and a login wall in front of a demo would be a
 * lock on an unlocked door.
 *
 * This is a redirect for the person, not an authorization check. The API
 * verifies every request itself; a cookie's presence here proves only that
 * somebody signed in at some point, which is exactly as much as a redirect
 * decision needs to know.
 */
export function middleware(request: NextRequest) {
  if (process.env.NEXT_PUBLIC_API_MODE !== "http") return NextResponse.next();
  if (request.cookies.has(SESSION_COOKIE)) return NextResponse.next();

  const login = new URL("/login", request.url);
  // Remembered so signing in returns the operator to the page they asked for,
  // which during an incident is rarely the dashboard.
  login.searchParams.set("next", request.nextUrl.pathname + request.nextUrl.search);

  return NextResponse.redirect(login);
=======
import {
  DEFAULT_SIGNED_IN_PATH,
  REFRESH_COOKIE,
  SESSION_COOKIE,
  SIGN_IN_PATH,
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
const PUBLIC_PATHS = new Set<string>([SIGN_IN_PATH]);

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
  "/api/auth/refresh",
  "/api/auth/logout",
  "/api/proxy",
];

export function middleware(request: NextRequest): NextResponse {
  const { pathname, search } = request.nextUrl;
  const session = readSession(request.cookies.get(SESSION_COOKIE)?.value);

  if (isPublic(pathname)) {
    // Someone already signed in has no business on the login page; send them
    // where they were going instead of showing a form that would log them in
    // again.
    if (session && pathname === SIGN_IN_PATH) {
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
>>>>>>> origin/main
}

export const config = {
  /**
<<<<<<< HEAD
   * Everything except the sign-in page, the API routes and static assets.
   *
   * `/api/*` is excluded because the proxy and the auth handlers must stay
   * reachable without a session — one of them is how a session is obtained.
   */
  matcher: ["/((?!login|api|_next/static|_next/image|favicon.ico).*)"],
=======
   * Everything except Next's own asset routes and static files. Written as a
   * negative lookahead so that a new page is covered by default; an allowlist
   * of protected routes would leave every future page unprotected until someone
   * remembered to add it.
   */
  matcher: ["/((?!_next/static|_next/image|favicon.ico|robots.txt|sitemap.xml|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|woff|woff2)$).*)"],
>>>>>>> origin/main
};
