import { NextResponse, type NextRequest } from "next/server";

import {
  DEFAULT_SIGNED_IN_PATH,
  REFRESH_COOKIE,
  SESSION_COOKIE,
  SIGN_IN_PATH,
  SIGN_UP_PATH,
  decodeAccessToken,
  readSession,
  safeRedirect,
  signInUrl,
} from "@/lib/auth/session";
import { parsePaidPlan, planBillingPath } from "@/lib/billing/plan-intent";
import { publicOrigin } from "@/lib/public-origin";
import { PUBLIC_INFO_PATHS } from "@/lib/site";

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
 * but proves nothing. The `(app)` layout and `/onboarding` layout re-check
 * server-side, and the API verifies the token on every request. Treating this
 * as the security boundary would be a mistake: it protects *navigation*, not
 * data.
 */

/** Routes reachable without a session, exactly. */
const PUBLIC_PATHS = new Set<string>([
  "/",
  SIGN_IN_PATH,
  SIGN_UP_PATH,
  // Followed from a link, possibly on a device that has never signed in — the
  // token in the URL is the credential, so a session must not be required.
  "/verify-email",
  // Where the OAuth round trip lands. It arrives holding a session in the URL
  // fragment and has not established one yet, so gating it on a cookie would
  // bounce the very request that is about to create one.
  "/login/callback",
  // Both halves of password recovery: the person asking has, by definition, no
  // way to sign in.
  "/forgot-password",
  "/reset-password",
  "/pricing",
  ...PUBLIC_INFO_PATHS,
]);

/**
 * Prefixes this middleware does not gate.
 *
 * The `/api/auth` routes that mint or clear a credential cannot require one.
 * `/api/proxy` is different and is listed here for a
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
  "/api/auth/mfa/verify",
  "/api/auth/mfa/enroll-begin",
  "/api/auth/mfa/enroll-complete",
  // Exchanges tokens the API already issued for cookies. It is how a session
  // begins, so it cannot require one.
  "/api/auth/session",
  "/api/auth/forgot-password",
  "/api/auth/reset-password",
  // Starts the GitHub (and Google) round trip. It exists to produce a session,
  // so it cannot require one.
  "/api/auth/oauth",
  "/api/proxy",
];

export function middleware(request: NextRequest): NextResponse {
  const { pathname, search } = request.nextUrl;
  const path = normalizePath(pathname);

  if (shouldUpgradeToHttps(request)) {
    const secureUrl = request.nextUrl.clone();
    secureUrl.protocol = "https:";
    return withSecurityHeaders(NextResponse.redirect(secureUrl, 308), path);
  }

  const accessToken = request.cookies.get(SESSION_COOKIE)?.value;
  const session = readSession(accessToken);

  // Passwords must never survive in a URL. Remove credentials accidentally
  // pasted into the login address before the page can render or redirect.
  if (path === SIGN_IN_PATH && hasCredentialQuery(request)) {
    const cleanUrl = request.nextUrl.clone();
    cleanUrl.searchParams.delete("password");
    cleanUrl.searchParams.delete("senha");
    cleanUrl.searchParams.delete("pass");
    cleanUrl.searchParams.delete("pwd");
    return withSecurityHeaders(NextResponse.redirect(cleanUrl), path);
  }

  if (isPublic(path)) {
    // Someone already signed in has no business on the sign-in or sign-up
    // forms; send them to the console instead. Note that this fires on a
    // *navigation*: the sign-up page hands over its one-time credentials
    // client-side precisely so that it never re-renders through here and loses
    // them.
    if (session && (path === SIGN_IN_PATH || path === SIGN_UP_PATH)) {
      const chosenPlan = parsePaidPlan(request.nextUrl.searchParams.get("plan"));
      const destination =
        path === SIGN_IN_PATH
          ? safeRedirect(request.nextUrl.searchParams.get("next"))
          : chosenPlan
            ? planBillingPath(chosenPlan)
            : DEFAULT_SIGNED_IN_PATH;
      return withSecurityHeaders(NextResponse.redirect(new URL(destination, publicOrigin(request))), path);
    }
    return withSecurityHeaders(NextResponse.next(), path);
  }

  if (session) return withSecurityHeaders(NextResponse.next(), path);

  // A session worth reviving: the refresh cookie is scoped to `/api` and is
  // not sent on page navigations, so the signal here is an access JWT that
  // we can still decode. `readSession` already rejected it as expired (or
  // inside the skew window), but the cookie is kept for the refresh TTL
  // precisely so this branch can fire. Asking for a password while a valid
  // refresh token is sitting on `/api` is the bug this is closing.
  const refreshable = request.cookies.has(REFRESH_COOKIE) || canResumeSession(accessToken);

  if (path.startsWith("/api/")) {
    // API routes get a status, never a redirect: a fetch that follows a 302 to
    // an HTML login page produces a parse error, which is the least useful
    // possible way to report "your session ended".
    return withSecurityHeaders(
      NextResponse.json(
        { error: { code: "unauthenticated", message: "Sign in to continue", refreshable } },
        { status: 401 },
      ),
      path,
    );
  }

  const destination = new URL(signInUrl(`${path}${search}`), publicOrigin(request));
  if (refreshable) destination.searchParams.set("resume", "1");

  return withSecurityHeaders(NextResponse.redirect(destination), path);
}

function withSecurityHeaders(response: NextResponse, pathname: string): NextResponse {
  response.headers.set("Referrer-Policy", "no-referrer");
  response.headers.set("X-Content-Type-Options", "nosniff");

  if (process.env.NODE_ENV === "production") {
    response.headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }

  if (pathname === SIGN_IN_PATH || pathname.startsWith("/api/auth/")) {
    response.headers.set("Cache-Control", "no-store");
  }

  return response;
}

/**
 * Upgrade only when the *browser* spoke HTTP.
 *
 * Platforms like Render and Vercel terminate TLS and forward HTTP to the app.
 * `nextUrl.protocol` is therefore `http:` even on a public HTTPS URL. Treating
 * that as a reason to redirect loops forever and makes `/login` unreachable.
 */
function shouldUpgradeToHttps(request: NextRequest): boolean {
  if (process.env.NODE_ENV !== "production") return false;

  const host = request.headers.get("host") ?? "";
  if (host.startsWith("localhost") || host.startsWith("127.0.0.1")) return false;

  const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",", 1)[0]?.trim();
  if (forwardedProto) return forwardedProto === "http";

  return request.nextUrl.protocol === "http:";
}

function hasCredentialQuery(request: NextRequest): boolean {
  return ["password", "senha", "pass", "pwd"].some((key) => request.nextUrl.searchParams.has(key));
}

function canResumeSession(token: string | undefined): boolean {
  if (!token) return false;
  return decodeAccessToken(token) !== null;
}

function normalizePath(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith("/")) return pathname.slice(0, -1);
  return pathname;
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
