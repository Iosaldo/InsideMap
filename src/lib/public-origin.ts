import type { NextRequest } from "next/server";

const INTERNAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i;

/**
 * Origin the browser should stay on.
 *
 * Render's proxy talks to the process on `localhost:$PORT` (often 10000) and
 * Next builds `request.url` from that host. A redirect based on it sends the
 * person to their own machine. `RENDER_EXTERNAL_URL` is set by the platform
 * and is not taken from the request, so it cannot be used as an open redirect.
 */
export function publicOrigin(request: NextRequest): string {
  const host = request.headers.get("host") ?? request.nextUrl.host;
  const external = process.env.RENDER_EXTERNAL_URL?.trim().replace(/\/+$/, "");
  if (INTERNAL_HOST.test(host) && external && external.startsWith("https://")) {
    return external;
  }
  return request.nextUrl.origin;
}
