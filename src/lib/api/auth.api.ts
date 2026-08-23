import { ApiError } from "./client";
import type { SessionProfile } from "@/types/organization";

/**
 * The authentication endpoints, which are the console's own, not the API's.
 *
 * Everything else in `lib/api` goes through `http()` to `/api/proxy`. These do
 * not, and the difference is deliberate: `/api/auth/*` are Next route handlers
 * that exist precisely to hold the tokens on the server and set httpOnly
 * cookies. Routing them through the proxy would defeat the reason they exist.
 *
 * They live here rather than inside components for the same reason as every
 * other adapter: one place owns the request shape, the error translation and
 * the response contract, so a screen never has to know either.
 */

/** Same envelope the API uses; the auth route handlers mirror it. */
interface ErrorEnvelope {
  error?: { code?: string; message?: string; detail?: string; requestId?: string };
}

/**
 * Posts to a console auth route and normalises the failure.
 *
 * Returns the parsed `data`, or throws `ApiError` carrying the route's own
 * stable code so a caller can branch on it — the same contract `http()` gives
 * for the API proper.
 */
async function post<T>(path: string, body?: unknown): Promise<T> {
  let response: Response;

  try {
    response = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch (cause) {
    throw new ApiError(
      "The console could not reach the sign-in service",
      0,
      "network_error",
      cause instanceof Error ? cause.message : undefined,
    );
  }

  if (!response.ok) {
    const envelope = (await response.json().catch(() => ({}))) as ErrorEnvelope;

    throw new ApiError(
      envelope.error?.message ?? response.statusText ?? "Request failed",
      response.status,
      envelope.error?.code ?? "request_failed",
      envelope.error?.detail,
      envelope.error?.requestId,
    );
  }

  if (response.status === 204) return undefined as T;

  const parsed = (await response.json().catch(() => ({}))) as { data?: T };
  return parsed.data as T;
}

export interface Credentials {
  email: string;
  password: string;
  /** Required only for a person who belongs to more than one organization. */
  organizationId?: string;
}

export function signIn(credentials: Credentials): Promise<{ profile: SessionProfile }> {
  return post("/api/auth/login", credentials);
}

export interface SignUpInput {
  organizationName: string;
  name: string;
  email: string;
  password: string;
}

/**
 * What registration returns.
 *
 * The API key, the webhook secret and the verification token exist exactly once
 * and are shown on screen immediately afterwards. They are deliberately not
 * persisted anywhere by the console.
 */
export interface SignUpResult {
  profile: SessionProfile;
  organization: { id: string; name: string; slug: string };
  apiKey: { prefix: string; plaintext: string };
  webhookSecret: string;
  emailVerification: { token: string; expiresAt: number };
}

export function signUp(input: SignUpInput): Promise<SignUpResult> {
  return post("/api/auth/signup", input);
}

export function signOut(): Promise<void> {
  return post("/api/auth/logout");
}

/** Silent re-authentication from the refresh cookie. Throws when there is none. */
export function refreshSession(): Promise<{ profile: SessionProfile }> {
  return post("/api/auth/refresh");
}

export function verifyEmail(token: string): Promise<{ verified: boolean }> {
  return post("/api/auth/verify-email", { token });
}

/** Exchanges tokens from an OAuth round trip for httpOnly cookies. */
export function establishSession(input: {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}): Promise<{ established: boolean }> {
  return post("/api/auth/session", input);
}

/**
 * What asking for a reset link returns.
 *
 * `delivered` is false while no email provider is configured, and `token` is
 * then present so the flow is usable at all. Both are reported honestly rather
 * than the console claiming a message was sent.
 */
export interface ForgotPasswordResult {
  delivered: boolean;
  token?: string;
  expiresAt?: number;
}

export function requestPasswordReset(email: string): Promise<ForgotPasswordResult> {
  return post("/api/auth/forgot-password", { email });
}

export function resetPassword(token: string, password: string): Promise<{ reset: boolean }> {
  return post("/api/auth/reset-password", { token, password });
}
