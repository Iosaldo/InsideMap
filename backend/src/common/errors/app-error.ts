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
  | "integration_disconnected"
  | "invalid_provisioning_token"
  | "permission_denied"
  | "not_found"
  | "signal_not_found"
  | "event_not_found"
  | "slug_taken"
  | "integration_exists"
  | "email_taken"
  | "invalid_verification_token"
  | "rate_limited"
  | "quota_exceeded"
  | "entitlement_limit_reached"
  | "entitlement_required"
  | "email_not_verified"
  | "ip_not_allowed"
  | "clock_skew"
  | "invalid_state"
  | "dependency_unavailable"
  | "database_unavailable"
  | "internal_error";

export type EntitlementErrorFields = {
  resource?: string;
  feature?: string;
  limit?: number | null;
  current?: number;
  plan?: string;
  upgradeRequired?: boolean;
};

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
    readonly extra?: EntitlementErrorFields,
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

  static integrationExists(name: string): AppError {
    // Expected rather than exceptional: the console offers the catalogue from a
    // list that can be seconds stale, so two operators connecting the same
    // vendor at once is normal traffic, not misuse.
    return new AppError(
      "integration_exists",
      "That source is already connected",
      409,
      `${name} is already connected to this workspace. Reconnect the existing integration instead of adding a second one.`,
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

  /**
   * The delivery authenticated, and the integration is switched off.
   *
   * Deliberately not `invalid_signature`: the caller proved it holds the signing
   * secret, so telling it the truth reveals nothing it did not already have, and
   * a provider staring at repeated 401s would go looking for a credential
   * problem that does not exist. 403 rather than 404 for the same reason — the
   * endpoint is real and the credential is valid; the integration is off.
   */
  static integrationDisconnected(): AppError {
    return new AppError(
      "integration_disconnected",
      "This integration is disconnected",
      403,
      "The credential is valid but the integration is not accepting deliveries. Reconnect it in InsideMap to resume.",
    );
  }

  static notFound(resource: string): AppError {
    const code: ErrorCode =
      resource === "signal" ? "signal_not_found" : resource === "event" ? "event_not_found" : "not_found";
    return new AppError(code, `${capitalize(resource)} not found`, 404, `No ${resource} matched the request.`);
  }

  /**
   * The request is well-formed and permitted, but the resource is not in a state
   * that allows it.
   *
   * 409 rather than 400: nothing about the request needs fixing, and a client
   * that retries after re-reading the resource may well succeed. It is also the
   * answer a caller gets when it loses a race — two operators approving the same
   * recommendation at once — so the message says what the state actually is
   * rather than implying the caller did something wrong.
   */
  static invalidState(resource: string, currentState: string, attempted: string): AppError {
    return new AppError(
      "invalid_state",
      `This ${resource} cannot be ${attempted}`,
      409,
      `It is already ${currentState}.`,
    );
  }

  /**
   * Something this request depends on is not available.
   *
   * 503 rather than 500: nothing is broken and nothing about the request needs
   * changing — a capability simply is not configured or is temporarily down, and
   * the same request may succeed later or on another deployment.
   */
  static dependencyUnavailable(detail: string): AppError {
    return new AppError("dependency_unavailable", "This capability is unavailable", 503, detail);
  }

  static databaseUnavailable(): AppError {
    return new AppError(
      "database_unavailable",
      "This data is temporarily unavailable",
      503,
      "The database could not accept the request. Retry shortly.",
    );
  }

  static rateLimited(retryAfterSeconds: number): AppError {
    return new AppError(
      "rate_limited",
      "Rate limit exceeded",
      429,
      `Retry after ${retryAfterSeconds} seconds.`,
    );
  }

  /**
   * The request is permitted, but this organization's plan has no remaining
   * capacity for the resource.
   *
   * 403 rather than 429: this is not a transient flood, it is a commercial
   * limit. Retrying without changing plan or deleting something will not help.
   */
  static quotaExceeded(resource: string, limit: number): AppError {
    return AppError.entitlementLimitReached({
      resource,
      limit,
      current: limit,
      plan: "free",
    });
  }

  static entitlementLimitReached(input: {
    resource: string;
    limit: number;
    current: number;
    plan: string;
  }): AppError {
    return new AppError(
      "entitlement_limit_reached",
      "Plan quota exceeded",
      403,
      `This plan allows ${input.limit} ${input.resource}.`,
      {
        resource: input.resource,
        limit: input.limit,
        current: input.current,
        plan: input.plan,
        upgradeRequired: true,
      },
    );
  }

  static entitlementRequired(feature: string, plan: string): AppError {
    return new AppError(
      "entitlement_required",
      "This feature is not on the current plan",
      403,
      `${feature} requires a higher plan.`,
      { feature, plan, upgradeRequired: true },
    );
  }

  /**
   * A console session exists, but the address has not been proven yet.
   *
   * 403 rather than 401: the credential is valid. The person can still call
   * `/auth/me`, reissue a verification link, and log out. API keys are not
   * gated on this — collectors are not people.
   */
  static emailNotVerified(): AppError {
    return new AppError(
      "email_not_verified",
      "Confirm your email address to continue",
      403,
      "Open the link we sent, or ask for a new one. Machine credentials are not affected.",
    );
  }

  /**
   * The credential is valid, but this address is outside the organization's
   * allowlist.
   *
   * Provider webhooks never hit this check: they authenticate by HMAC and
   * arrive from ranges the customer cannot list.
   */
  static ipNotAllowed(): AppError {
    return new AppError(
      "ip_not_allowed",
      "This address is not allowed",
      403,
      "Console sessions and API keys must come from an address in this organization's allowlist. Inbound provider webhooks are not checked against it.",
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
