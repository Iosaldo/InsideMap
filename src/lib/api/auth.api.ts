import { ApiError, http } from "./client";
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

export type SignInResult =
  | { status: "authenticated"; profile: SessionProfile }
  | { status: "mfa_required"; mfaToken: string; expiresIn: number }
  | { status: "mfa_enrollment_required"; mfaToken: string; expiresIn: number }
  | { status: "email_verification_required" };

export function signIn(credentials: Credentials): Promise<SignInResult> {
  return post("/api/auth/login", credentials);
}

export function verifyMfa(input: { mfaToken: string; code: string }): Promise<{ profile: SessionProfile }> {
  return post("/api/auth/mfa/verify", input);
}

export function beginLoginMfaEnrolment(mfaToken: string): Promise<{ secret: string; otpauthUrl: string }> {
  return post("/api/auth/mfa/enroll-begin", { mfaToken });
}

export function confirmLoginMfaEnrolment(input: {
  mfaToken: string;
  code: string;
}): Promise<{ profile: SessionProfile; backupCodes: string[] }> {
  return post("/api/auth/mfa/enroll-complete", input);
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
 * The API key, the webhook secret exist exactly once
 * and are shown on screen immediately afterwards. They are deliberately not
 * persisted anywhere by the console. Verification is emailed, never returned.
 */
export interface SignUpResult {
  status: "email_verification_required";
  profile: SessionProfile;
  organization: { id: string; name: string; slug: string };
  apiKey: { prefix: string; plaintext: string };
  webhookSecret: string;
  emailVerification: { delivered: boolean; expiresAt: number };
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

/** Issues a fresh verification link for a leftover unverified session. */
export function reissueVerificationLink(): Promise<{ delivered: boolean; expiresAt: number }> {
  return http<{ delivered: boolean; expiresAt: number }>("/auth/verification-link", { method: "POST" });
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
 * `delivered` is whether this deployment has a mailer, not whether this address
 * received anything. Known and unknown addresses get the same value.
 */
export interface ForgotPasswordResult {
  delivered: boolean;
}

export function requestPasswordReset(email: string): Promise<ForgotPasswordResult> {
  return post("/api/auth/forgot-password", { email });
}

export function resetPassword(token: string, password: string): Promise<{ reset: boolean }> {
  return post("/api/auth/reset-password", { token, password });
}
