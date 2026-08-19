import { REFERENCE_NOW } from "@/lib/constants";
import type { DataEnvelope } from "@/types/common";

/**
 * The single transport boundary.
 *
 * Two paths live here, and which one an `*.api.ts` module uses is how you tell,
 * without running anything, whether a screen is real yet:
 *
 *  - `http()` calls the API through the console's own proxy. Signals use it.
 *  - `request()` resolves the in-memory mock dataset. Everything else uses it.
 *
 * The split is deliberate and temporary. Hiding it behind one function that
 * silently falls back to mocks would make an empty screen and a broken API
 * indistinguishable, which is the failure this product is supposed to be good at
 * pointing out.
 */

/**
 * Requests go to `/api/proxy`, never straight to the API.
 *
 * The session lives in an httpOnly cookie that only the server can read, so the
 * proxy is what attaches it. A direct browser-to-API call would require handing
 * the token to JavaScript, and then any script on the page could take it.
 */
export const API_BASE_URL = "/api/proxy";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    readonly detail?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }

  get isPermissionDenied() {
    return this.status === 403;
  }

  get isNotFound() {
    return this.status === 404;
  }
}

export function notFound(resource: string): never {
  throw new ApiError(`${resource} not found`, 404, "not_found", `No ${resource} matched the request.`);
}

export function permissionDenied(action: string): never {
  throw new ApiError(
    "You do not have permission to perform this action",
    403,
    "permission_denied",
    `Your role does not include ${action}. An owner or admin can grant it.`,
  );
}

/** Simulated round-trip so loading and skeleton states are exercised in development. */
const MOCK_LATENCY_MS = process.env.NODE_ENV === "development" ? 220 : 60;

function delay(ms: number) {
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

/**
 * Resolve a value as if it came from the network.
 *
 * `latencyFactor` lets heavier endpoints (event search, simulation runs) feel
 * heavier, which is what makes the loading states worth designing.
 */
export async function request<T>(
  resolver: () => T | Promise<T>,
  options: { latencyFactor?: number; signal?: AbortSignal } = {},
): Promise<T> {
  const { latencyFactor = 1, signal } = options;
  await delay(MOCK_LATENCY_MS * latencyFactor);

  if (signal?.aborted) {
    throw new ApiError("Request aborted", 499, "aborted");
  }

  return resolver();
}

export function envelope<T>(
  data: T,
  partial?: DataEnvelope<T>["partial"],
): DataEnvelope<T> {
  return { data, partial, generatedAt: REFERENCE_NOW };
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
  error?: { code?: string; message?: string; detail?: string };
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

    try {
      const body = (await response.json()) as ErrorEnvelope;
      code = body.error?.code ?? code;
      message = body.error?.message ?? message;
      detail = body.error?.detail;
    } catch {
      // Non-JSON error body; the status alone has to carry the meaning.
    }

    throw new ApiError(message, response.status, code, detail);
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
