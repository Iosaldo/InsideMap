import type { AuthenticatedRequest } from "../../modules/auth/tenant-context";
import type { ResponseMeta } from "./envelope";

/**
 * Response metadata, built the same way by every controller.
 *
 * The request id is the thread that ties a user-reported failure to its log
 * lines, so a controller that forgets to echo it breaks support before it breaks
 * anything else. One helper is cheaper than remembering.
 */
export function requestMeta(request: AuthenticatedRequest, generatedAt: number): ResponseMeta {
  return {
    requestId: (request.headers["x-request-id"] as string | undefined) ?? "unknown",
    generatedAt,
  };
}
