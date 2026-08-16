import type { ResponseMeta } from "./envelope";

/**
 * Response metadata, built the same way by every controller.
 *
 * The request id is the thread that ties a user-reported failure to its log
 * lines, so a controller that forgets to echo it breaks support before it breaks
 * anything else. One helper is cheaper than remembering.
 *
 * It takes the header bag rather than the request type from `modules/auth`
 * deliberately: `common/` sits underneath `modules/` and must not import from
 * it. The inverted edge is a real cycle — the auth guard reaches down into
 * `common/errors` — and it resolves differently under the test runner than
 * under the application's own loader, which is the worst kind of bug to own.
 */
export function requestMeta(
  request: { headers: Record<string, unknown> },
  generatedAt: number,
): ResponseMeta {
  const requestId = request.headers["x-request-id"];

  return {
    requestId: typeof requestId === "string" ? requestId : "unknown",
    generatedAt,
  };
}
