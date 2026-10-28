import type { DataEnvelope } from "@/types/common";

/**
 * The single transport boundary.
 *
 * Every `*.api.ts` module now goes through `http()`, which calls the real API
 * via the console's own proxy. There is deliberately no fallback path: an
 * endpoint the API does not serve yet fails loudly as a 404 rather than
 * resolving to plausible-looking data, because a screen that renders invented
 * numbers is indistinguishable from one that works — and this product exists to
 * point out exactly that class of mistake.
 *
 * The console's own `/api/auth/*` routes are the one exception and live in
 * `auth.api.ts`: they exist precisely to keep tokens on the server and set
 * httpOnly cookies, so routing them through the proxy would defeat them.
 */

/**
 * Requests go to `/api/proxy`, never straight to the API.
 *
 * The session lives in an httpOnly cookie that only the server can read, so the
 * proxy is what attaches it. A direct browser-to-API call would require handing
 * the token to JavaScript, and then any script on the page could take it.
 */
export const API_BASE_URL = "/api/proxy";

/**
 * Every failure the console can surface, in one shape.
 *
 * `code` is the API's own stable identifier and is what callers branch on; the
 * message is for people and may be reworded. `requestId` is carried so a person
 * looking at an error on screen can quote something an operator can find in the
 * logs — without which "it failed" is unactionable for both of them.
 */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    readonly detail?: string,
    readonly requestId?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }

  /** The session is gone or expired. Recoverable by signing in again. */
  get isUnauthenticated() {
    return this.status === 401;
  }

  get isPermissionDenied() {
    return this.status === 403;
  }

  get isNotFound() {
    return this.status === 404;
  }

  /** The resource moved under the caller — reload and try again. */
  get isConflict() {
    return this.status === 409;
  }

  get isRateLimited() {
    return this.status === 429;
  }

  /** Nothing is broken; a capability is unconfigured or temporarily down. */
  get isDependencyUnavailable() {
    return this.status === 503;
  }

  /** True when retrying the identical request could plausibly succeed. */
  get isRetryable() {
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }
}

/** The API's success shape. Every endpoint returns it; see backend envelope.ts. */
interface SuccessEnvelope<T> {
  data: T;
  meta?: {
    requestId?: string;
    generatedAt?: number;
    pagination?: { nextCursor: string | null; hasMore: boolean; limit: number };
    partial?: DataEnvelope<T>["partial"];
  };
}

interface ErrorEnvelope {
  error?: { code?: string; message?: string; detail?: string; requestId?: string };
}

/**
 * A call to the API, through the proxy.
 *
 * Unwraps the envelope so callers deal in domain objects, and turns every
 * failure into an `ApiError` carrying the API's own stable `code`. Components
 * branch on that code; the message is for people and may be reworded.
 */
export async function http<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;

  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      ...init,
      // Tenant-scoped. A cached GET served to the next person on the same
      // browser profile is how one session's dashboard becomes another's.
      cache: "no-store",
      headers: {
        "Content-Type": "application/json",
        ...init?.headers,
      },
    });
  } catch (cause) {
    // A dead network and a rejected request are different problems with
    // different fixes, so they are not collapsed into one message.
    throw new ApiError(
      "The console could not reach the API",
      0,
      "network_error",
      cause instanceof Error ? cause.message : undefined,
    );
  }

  if (!response.ok) {
    let code = "request_failed";
    let message = response.statusText || "Request failed";
    let detail: string | undefined;
    let requestId: string | undefined;

    try {
      const body = (await response.json()) as ErrorEnvelope;
      code = body.error?.code ?? code;
      message = body.error?.message ?? message;
      detail = body.error?.detail;
      requestId = body.error?.requestId;
    } catch {
      // Non-JSON error body; the status alone has to carry the meaning.
    }

    throw new ApiError(message, response.status, code, detail, requestId);
  }

  if (response.status === 204) return undefined as T;

  const body = (await response.json()) as SuccessEnvelope<T>;
  return body.data;
}

/**
 * Builds a query string from filter objects, dropping anything empty.
 *
 * Arrays are joined with commas because that is what the API's query schema
 * parses; sending `?states=active&states=muted` would be rejected.
 */
export function queryString(params: Record<string, unknown>): string {
  const search = new URLSearchParams();

  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    if (Array.isArray(value)) {
      if (value.length === 0) continue;
      search.set(key, value.join(","));
      continue;
    }
    search.set(key, String(value));
  }

  const encoded = search.toString();
  return encoded.length > 0 ? `?${encoded}` : "";
}
