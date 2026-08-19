/**
 * Application errors.
 *
 * Every failure the API can produce is one of these, carrying a stable
 * machine-readable `code`. Clients branch on the code; the message is for
 * humans and may be reworded without breaking anyone.
 */

export type ErrorCode =
  | "validation_failed"
  | "invalid_payload"
  | "unsupported_source"
  | "payload_too_large"
  | "unauthenticated"
  | "invalid_api_key"
  | "invalid_signature"
  | "invalid_provisioning_token"
  | "permission_denied"
  | "not_found"
  | "signal_not_found"
  | "event_not_found"
  | "slug_taken"
  | "email_taken"
  | "invalid_verification_token"
  | "rate_limited"
  | "clock_skew"
  | "internal_error";

export class AppError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly status: number,
    /**
     * Operator-facing elaboration. Safe to return to the client — it must never
     * contain internal identifiers, secrets or stack information.
     */
    readonly detail?: string,
  ) {
    super(message);
    this.name = "AppError";
  }

  static validation(message: string, detail?: string): AppError {
    return new AppError("validation_failed", message, 400, detail);
  }

  static invalidPayload(message: string, detail?: string): AppError {
    return new AppError("invalid_payload", message, 422, detail);
  }

  static unauthenticated(detail?: string): AppError {
    return new AppError("unauthenticated", "Authentication required", 401, detail);
  }

  static invalidApiKey(): AppError {
    // Deliberately uniform: whether the key is unknown, revoked or expired is
    // not disclosed, because the difference is useful only to an attacker
    // enumerating keys.
    return new AppError("invalid_api_key", "The API key is not valid", 401);
  }

  static invalidSignature(detail?: string): AppError {
    return new AppError("invalid_signature", "Webhook signature verification failed", 401, detail);
  }

  static invalidProvisioningToken(): AppError {
    return new AppError(
      "invalid_provisioning_token",
      "The provisioning token is not valid",
      401,
      "Account provisioning requires the operator token in X-Provisioning-Token.",
    );
  }

  /**
   * Signup with an address that already has an account.
   *
   * This does disclose that the address is registered, and unavoidably so: an
   * endpoint that creates an account cannot both do its job and hide whether one
   * exists. Sign-in stays uniform, which is where the disclosure would actually
   * be worth something to someone probing.
   */
  static emailTaken(): AppError {
    return new AppError(
      "email_taken",
      "That email address already has an account",
      409,
      "Sign in instead, or use a different address.",
    );
  }

  static invalidVerificationToken(): AppError {
    // Unknown, expired, already redeemed and issued-for-another-address all
    // answer identically: the difference only helps someone guessing.
    return new AppError(
      "invalid_verification_token",
      "This verification link is not valid",
      400,
      "Links expire and can be used once. Ask for a new one from your account settings.",
    );
  }

  static slugTaken(slug: string): AppError {
    // This does disclose that some organization already holds the slug, which
    // is unavoidable: the namespace is global and the caller has to be told why
    // the name was refused. The endpoint is gated behind the provisioning token
    // precisely so that this is an operator learning it, not the internet.
    return new AppError(
      "slug_taken",
      "That organization slug is already in use",
      409,
      `Choose a slug other than "${slug}".`,
    );
  }

  static permissionDenied(action: string): AppError {
    return new AppError(
      "permission_denied",
      "You do not have permission to perform this action",
      403,
      `Your credential does not include ${action}.`,
    );
  }

  static notFound(resource: string): AppError {
    const code: ErrorCode =
      resource === "signal" ? "signal_not_found" : resource === "event" ? "event_not_found" : "not_found";
    return new AppError(code, `${capitalize(resource)} not found`, 404, `No ${resource} matched the request.`);
  }

  static rateLimited(retryAfterSeconds: number): AppError {
    return new AppError(
      "rate_limited",
      "Rate limit exceeded",
      429,
      `Retry after ${retryAfterSeconds} seconds.`,
    );
  }

  static payloadTooLarge(limitBytes: number): AppError {
    return new AppError(
      "payload_too_large",
      "Request body exceeds the permitted size",
      413,
      `The limit is ${limitBytes} bytes.`,
    );
  }
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}
