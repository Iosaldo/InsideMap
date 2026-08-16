import { NextResponse, type NextRequest } from "next/server";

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
}

export const config = {
  /**
   * Everything except the sign-in page, the API routes and static assets.
   *
   * `/api/*` is excluded because the proxy and the auth handlers must stay
   * reachable without a session — one of them is how a session is obtained.
   */
  matcher: ["/((?!login|api|_next/static|_next/image|favicon.ico).*)"],
};
