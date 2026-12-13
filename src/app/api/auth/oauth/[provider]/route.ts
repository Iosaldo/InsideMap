import { NextResponse, type NextRequest } from "next/server";

import { API_URL } from "@/lib/auth/server";
import { safeRedirect } from "@/lib/auth/session";
import { publicOrigin } from "@/lib/public-origin";

/**
 * Starts a sign-in round trip with GitHub (or Google).
 *
 * The browser cannot call the API directly: that URL is not same-origin and a
 * 503 from an unconfigured provider would land as JSON in the address bar. This
 * hop asks the API where to send the person, then 302s them there — or back to
 * `/login` with a reason the form can explain.
 */

const PROVIDERS = new Set(["github", "google"]);

/**
 * Hosts the console will 302 the browser to after the API starts an OAuth
 * round trip. Anything else — including an absolute URL the API should never
 * have emitted — lands back on `/login` rather than becoming an open redirect
 * the console forwarded.
 */
const OAUTH_AUTHORIZE_HOSTS = new Set(["github.com", "accounts.google.com"]);

function isAllowedOAuthLocation(location: string, apiBase: string): boolean {
  let url: URL;
  try {
    url = new URL(location, apiBase);
  } catch {
    return false;
  }

  if (url.username || url.password) return false;

  if (url.protocol === "http:") {
    try {
      return url.origin === new URL(apiBase).origin;
    } catch {
      return false;
    }
  }

  if (url.protocol !== "https:") return false;

  const host = url.hostname.toLowerCase();
  if (OAUTH_AUTHORIZE_HOSTS.has(host)) return true;

  try {
    return url.origin === new URL(apiBase).origin;
  } catch {
    return false;
  }
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ provider: string }> },
): Promise<NextResponse> {
  const { provider } = await context.params;
  const login = new URL("/login", publicOrigin(request));

  if (!PROVIDERS.has(provider)) {
    login.searchParams.set("oauth_error", "invalid_request");
    return NextResponse.redirect(login);
  }

  const redirectTo = safeRedirect(request.nextUrl.searchParams.get("redirectTo"));
  const start = new URL(`${API_URL}/auth/oauth/${provider}`);
  start.searchParams.set("redirectTo", redirectTo);

  let upstream: Response;
  try {
    upstream = await fetch(start, { redirect: "manual", cache: "no-store" });
  } catch {
    login.searchParams.set("oauth_error", "unavailable");
    return NextResponse.redirect(login);
  }

  if (upstream.status === 503) {
    login.searchParams.set("oauth_error", "not_configured");
    return NextResponse.redirect(login);
  }

  const location = upstream.headers.get("location");
  if (upstream.status >= 300 && upstream.status < 400 && location) {
    if (!isAllowedOAuthLocation(location, start.toString())) {
      login.searchParams.set("oauth_error", "invalid_request");
      return NextResponse.redirect(login);
    }
    return NextResponse.redirect(new URL(location, start), 302);
  }

  login.searchParams.set("oauth_error", "invalid_request");
  return NextResponse.redirect(login);
}
