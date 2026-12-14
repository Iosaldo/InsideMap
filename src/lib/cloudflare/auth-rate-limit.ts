/**
 * Per-visitor limit on sign-in attempts, applied in the Cloudflare Worker.
 *
 * The API only sees the address of whatever proxies to it, so its own limit is
 * shared by everybody. Cloudflare knows the visitor's address.
 */
export interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

// Session upkeep, not a guess at a credential.
const EXEMPT = new Set(["/api/auth/logout", "/api/auth/refresh"]);

export async function limitAuthAttempt(request: Request, limiter: RateLimiter): Promise<Response | null> {
  const { pathname } = new URL(request.url);
  if (request.method !== "POST" || !pathname.startsWith("/api/auth/") || EXEMPT.has(pathname)) return null;

  const key = request.headers.get("cf-connecting-ip") ?? "unknown";
  if ((await limiter.limit({ key })).success) return null;

  return Response.json(
    { error: { code: "rate_limited", message: "Too many attempts. Wait a minute and try again." } },
    { status: 429, headers: { "Retry-After": "60" } },
  );
}
