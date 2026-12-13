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
 *
 * Normalize stays on `SourceAdapter`. A vendor is only offered as available
 * when both a connector (this interface) *or* a webhook-handover path and a
 * registered adapter exist. Methods other than `vendor` / `label` / `authMode`
 * are optional so a webhook-only source does not have to pretend it can OAuth.
 */

/** How this vendor is connected. The wizard reads this, not a boolean `oauth?`. */
export type ConnectorAuthMode =
  | "oauth"
  | "github_app"
  | "api_key"
  | "connection"
  | "webhook_handover";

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

export interface ConnectorRefreshInput {
  accessToken: string;
  refreshToken: string;
  clientId: string;
  clientSecret: string;
}

export interface ConnectorToken {
  accessToken: string;
  refreshToken: string | null;
  /** Epoch millis, or null for a token the provider does not expire. */
  expiresAt: number | null;
  /** What was actually granted, which can be less than what was asked for. */
  scopes: string[];
  /**
   * Workspace or account id at the provider, when known at token exchange.
   * Slack: `team_id`. GitHub leaves this unset until a repository is picked.
   */
  externalId?: string | null;
  /** Safe to show: workspace name. Never a token. */
  accountLabel?: string | null;
}

/** Something an integration can be pointed at — a repository, a workspace. */
export interface ConnectorColumn {
  name: string;
  dataType: string;
}

export interface ConnectorResource {
  /** Stable, provider-side identifier. Becomes `Integration.externalId`. */
  id: string;
  label: string;
  description: string;
  /** Whether the resource is private at the provider. Shown, never enforced. */
  private: boolean;
  /** Provider vocabulary: `repository`, `channel`, `spreadsheet`, `table`. */
  type?: string;
  columns?: ConnectorColumn[];
  /** True when this organization already mapped the resource. */
  selected?: boolean;
  mapping?: Record<string, unknown>;
}

export interface ConnectorSubscription {
  /** The provider's id for the webhook, so it can be removed later. */
  subscriptionId: string;
}

/**
 * Decrypted material the connector may present to the provider.
 *
 * `accessToken` is an OAuth or installation token. `secret` is the same row
 * used as an API key or a connection JSON — never logged, never returned.
 */
export interface ConnectorBoundResource {
  id: string;
  metadata: Record<string, unknown>;
}

export interface ConnectorContext {
  organizationId: string;
  integrationId: string;
  accessToken: string | null;
  secret: string | null;
  /** Selected resources and their non-secret mapping. Empty until the operator picks. */
  resources: ConnectorBoundResource[];
}

export interface ConnectorValidationResult {
  ok: boolean;
  /** Safe to show: "acme-prod", never a key. */
  accountLabel: string | null;
  detail: string;
}

export interface ConnectorHealthResult {
  ok: boolean;
  detail: string;
}

export interface ConnectorPollResult {
  /** Provider envelopes. Each is run through the vendor's `SourceAdapter`. */
  events: unknown[];
  cursor: string | null;
}

export interface ConnectorSyncResult {
  recordsProcessed: number;
  recordsFailed: number;
  cursor: string | null;
}

export interface ConnectorProvider {
  readonly vendor: string;
  readonly label: string;
  readonly authMode: ConnectorAuthMode;
  /**
   * Whether `subscribe` registers a per-integration delivery URL.
   *
   * GitHub does. Slack Events API does not — one Request URL per app — so
   * subscribe there means joining a channel, not minting `/webhooks/slack/:handle`.
   * Defaults to true when omitted.
   */
  readonly registersDeliveryUrl?: boolean;

  authorizeUrl?(input: ConnectorAuthorizeInput): string;
  exchange?(input: ConnectorExchangeInput): Promise<ConnectorToken>;
  refresh?(input: ConnectorRefreshInput): Promise<ConnectorToken>;

  validate?(connection: ConnectorContext): Promise<ConnectorValidationResult>;
  test?(connection: ConnectorContext): Promise<ConnectorHealthResult>;

  /**
   * What this token can be pointed at.
   *
   * Implementations must return only resources the token can actually subscribe
   * to. Listing one it cannot produces a failure *after* the operator has chosen,
   * which is the worst possible moment to discover a permission problem.
   */
  listResources?(connection: ConnectorContext): Promise<ConnectorResource[]>;

  subscribe?(input: {
    accessToken: string;
    resourceId: string;
    deliveryUrl: string;
    secret: string;
  }): Promise<ConnectorSubscription>;

  /** Removing a subscription that is already gone is a success, not an error. */
  unsubscribe?(input: {
    accessToken: string;
    resourceId: string;
    subscriptionId: string;
  }): Promise<void>;

  /**
   * Updates an existing subscription in place (for example, GitHub webhook
   * event list) without rotating secrets or minting a new delivery URL.
   */
  syncSubscription?(input: {
    accessToken: string;
    resourceId: string;
    subscriptionId: string;
  }): Promise<void>;

  poll?(connection: ConnectorContext, cursor: string | null): Promise<ConnectorPollResult>;
  initialSync?(
    connection: ConnectorContext,
    resources: ConnectorResource[],
  ): Promise<ConnectorSyncResult>;

  /** Revoke at the provider. Historical events stay. */
  disconnect?(connection: ConnectorContext): Promise<void>;
}

/** Raised when a provider refuses. Carries a message safe to show an operator. */
export class ConnectorError extends Error {
  constructor(
    message: string,
    readonly status: number | null = null,
    /** Set on 429 when the provider said when to retry. */
    readonly retryAfterMs: number | null = null,
  ) {
    super(message);
    this.name = "ConnectorError";
  }
}

export function connectorCanAuthorize(connector: ConnectorProvider): boolean {
  return typeof connector.authorizeUrl === "function" && typeof connector.exchange === "function";
}

export function connectorCanSync(connector: ConnectorProvider): boolean {
  return typeof connector.poll === "function" || typeof connector.initialSync === "function";
}

export function connectorRegistersDeliveryUrl(connector: ConnectorProvider): boolean {
  return connector.registersDeliveryUrl !== false;
}
