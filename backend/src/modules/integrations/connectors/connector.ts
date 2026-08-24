/**
 * Connectors — providers InsideMap can be *authorized against*.
 *
 * Deliberately separate from `modules/auth/oauth/providers.ts`, which looks
 * similar and answers a different question. That one establishes who a person
 * is: it asks for `read:user user:email`, its result is a profile, and getting
 * `emailVerified` wrong there is an account-takeover primitive. This one
 * establishes what an organization has granted access to: it asks for scopes
 * over resources, its result is a token we keep, and its risk is a webhook
 * registered on the wrong repository. Merging them would mean one set of scopes
 * serving both, which is how a sign-in button ends up asking for write access to
 * source code.
 *
 * A connector is registered unconditionally; whether it is *usable* depends on
 * the deployment having credentials, which the service checks — the same split
 * the auth registry makes, so "we do not support that vendor" (404) stays
 * distinct from "this deployment has not configured it" (503).
 */

export interface ConnectorAuthorizeInput {
  clientId: string;
  redirectUri: string;
  state: string;
  scopes: string;
  codeChallenge: string;
}

export interface ConnectorExchangeInput {
  code: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  codeVerifier: string;
}

export interface ConnectorToken {
  accessToken: string;
  refreshToken: string | null;
  /** Epoch millis, or null for a token the provider does not expire. */
  expiresAt: number | null;
  /** What was actually granted, which can be less than what was asked for. */
  scopes: string[];
}

/** Something an integration can be pointed at — a repository, a workspace. */
export interface ConnectorResource {
  /** Stable, provider-side identifier. Becomes `Integration.externalId`. */
  id: string;
  label: string;
  description: string;
  /** Whether the resource is private at the provider. Shown, never enforced. */
  private: boolean;
}

export interface ConnectorSubscription {
  /** The provider's id for the webhook, so it can be removed later. */
  subscriptionId: string;
}

export interface ConnectorProvider {
  readonly vendor: string;
  readonly label: string;

  authorizeUrl(input: ConnectorAuthorizeInput): string;
  exchange(input: ConnectorExchangeInput): Promise<ConnectorToken>;

  /**
   * What this token can be pointed at.
   *
   * Implementations must return only resources the token can actually subscribe
   * to. Listing one it cannot produces a failure *after* the operator has chosen,
   * which is the worst possible moment to discover a permission problem.
   */
  listResources(accessToken: string): Promise<ConnectorResource[]>;

  subscribe(input: {
    accessToken: string;
    resourceId: string;
    deliveryUrl: string;
    secret: string;
  }): Promise<ConnectorSubscription>;

  /** Removing a subscription that is already gone is a success, not an error. */
  unsubscribe(input: {
    accessToken: string;
    resourceId: string;
    subscriptionId: string;
  }): Promise<void>;
}

/** Raised when a provider refuses. Carries a message safe to show an operator. */
export class ConnectorError extends Error {
  constructor(
    message: string,
    readonly status: number | null = null,
  ) {
    super(message);
    this.name = "ConnectorError";
  }
}
