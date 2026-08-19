import { REFERENCE_NOW } from "@/lib/constants";
import type { DataEnvelope } from "@/types/common";

/**
 * The single transport boundary.
 *
<<<<<<< HEAD
 * Two drivers live behind it. `mock` resolves against the in-memory dataset and
 * is the default, so the console runs with no backend, no database and no
 * signup. `http` talks to the real API. Nothing above this file knows which one
 * answered — the `*.api.ts` modules declare both paths and this module chooses.
 *
 * Keeping the mock as a supported driver rather than deleting it is deliberate:
 * it is what makes the interface reviewable without infrastructure, and it is
 * the only way the loading, empty and partial states stay exercised.
 */

export type ApiMode = "mock" | "http";

export const API_MODE: ApiMode =
  process.env.NEXT_PUBLIC_API_MODE === "http" ? "http" : "mock";

/**
 * Same-origin by default.
 *
 * The browser must never hold the platform API key — it is organization-scoped
 * and carries write scope — so requests go to this application's own route
 * handler, which injects the credential server-side. See
 * `app/api/v1/[...path]/route.ts`.
 */
export const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL ?? "/api/v1";
=======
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
>>>>>>> origin/main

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

/**
 * Picks the driver.
 *
 * Every `*.api.ts` function declares both paths and hands them here, so the two
 * implementations of an endpoint sit side by side in one file and cannot drift
 * apart unnoticed.
 */
export function resolve<T>(
  mock: () => T | Promise<T>,
  live: () => Promise<T>,
  options: { latencyFactor?: number; signal?: AbortSignal } = {},
): Promise<T> {
  if (API_MODE === "http") return live();
  return request(mock, options);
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
<<<<<<< HEAD
 * A domain the API does not serve yet.
 *
 * Against a real backend these fail rather than falling back to the bundled
 * dataset. Sample recommendations rendered beside measured error rates would be
 * read as real ones — and a product whose entire claim is that it never presents
 * an inference as a fact cannot ship a surface that presents fiction as
 * measurement. The console has an error state; this is what it is for.
 */
export function notImplemented(domain: string, blockedOn: string): never {
  throw new ApiError(
    `${domain} is not available from this backend yet`,
    501,
    "not_implemented",
    `${blockedOn} The bundled dataset still demonstrates this surface — run the console without NEXT_PUBLIC_API_MODE=http to explore it.`,
  );
}

// ── HTTP ────────────────────────────────────────────────────────────────────

/** The API's success envelope. `meta` carries everything about the response. */
interface SuccessEnvelope<T> {
  data: T;
  meta: {
    requestId: string;
    generatedAt: number;
    pagination?: { nextCursor: string | null; hasMore: boolean; limit: number };
    partial?: { reason: string; missingSources: string[]; coverage: number };
  };
}

export interface HttpResult<T> {
  data: T;
  meta: SuccessEnvelope<T>["meta"];
}

export type QueryValue = string | number | boolean | readonly string[] | undefined | null;

/**
 * Serialises query parameters the way the API reads them.
 *
 * Arrays join on a comma, because that is the wire format for a repeatable
 * filter. An **empty** array is omitted entirely rather than sent as
 * `?severities=` — the API rejects the empty form, and rightly: it almost always
 * means a client built the string wrong, and answering it with every row would
 * hide the bug.
 */
export function toQuery(params: Record<string, QueryValue>): string {
  const search = new URLSearchParams();

  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      if (value.length === 0) continue;
      search.set(key, value.join(","));
      continue;
    }
    const scalar = String(value);
    if (scalar.length === 0) continue;
    search.set(key, scalar);
  }

  const serialised = search.toString();
  return serialised.length > 0 ? `?${serialised}` : "";
}

/**
 * A real request, returning the payload and its metadata.
 *
 * Use this when the caller needs `meta` — pagination cursors, or the partiality
 * notice the events surface renders. Most callers want `http()` instead.
 */
export async function httpWithMeta<T>(
  path: string,
  init?: RequestInit,
): Promise<HttpResult<T>> {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...init?.headers },
  });
=======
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
>>>>>>> origin/main

  if (!response.ok) {
    let code = "request_failed";
    let message = response.statusText || "Request failed";
    let detail: string | undefined;
<<<<<<< HEAD
    let message = response.statusText || "Request failed";

    try {
      // The API nests failures under `error`, so that a success and a failure
      // can never be told apart by the presence of a top-level field.
      const body = (await response.json()) as {
        error?: { code?: string; message?: string; detail?: string };
      };
      code = body.error?.code ?? code;
      detail = body.error?.detail;
      message = body.error?.message ?? message;
=======

    try {
      const body = (await response.json()) as ErrorEnvelope;
      code = body.error?.code ?? code;
      message = body.error?.message ?? message;
      detail = body.error?.detail;
>>>>>>> origin/main
    } catch {
      // Non-JSON error body; the status alone has to carry the meaning.
    }

    throw new ApiError(message, response.status, code, detail);
  }

<<<<<<< HEAD
  const body = (await response.json()) as SuccessEnvelope<T>;
  return { data: body.data, meta: body.meta };
}

/** A real request, unwrapped to the payload. */
export async function http<T>(path: string, init?: RequestInit): Promise<T> {
  const { data } = await httpWithMeta<T>(path, init);
  return data;
=======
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
>>>>>>> origin/main
}
