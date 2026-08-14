import { REFERENCE_NOW } from "@/lib/constants";
import type { DataEnvelope } from "@/types/common";

/**
 * The single transport boundary.
 *
 * Today every call resolves against the in-memory mock dataset. When a real REST
 * backend exists, only `request` changes — the `*.api.ts` modules, the query
 * hooks and every component above them stay exactly as they are.
 */

export const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL ?? "/api/v1";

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

/**
 * Real HTTP call, unused while the app runs on mock data but kept wired so the
 * swap is a one-line change in each api module rather than a rewrite.
 */
export async function http<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...init?.headers,
    },
  });

  if (!response.ok) {
    let code = "request_failed";
    let detail: string | undefined;
    try {
      const body = (await response.json()) as { code?: string; detail?: string };
      code = body.code ?? code;
      detail = body.detail;
    } catch {
      // Non-JSON error body; the status alone has to carry the meaning.
    }
    throw new ApiError(response.statusText || "Request failed", response.status, code, detail);
  }

  return (await response.json()) as T;
}
