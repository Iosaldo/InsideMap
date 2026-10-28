import type { Actor, Environment, HealthStatus, Role } from "./common";

export type IntegrationCategory =
  | "development"
  | "communication"
  | "payments"
  | "databases"
  | "cloud"
  | "productivity";

export type IntegrationState = "connected" | "degraded" | "error" | "disconnected";

export interface Integration {
  id: string;
  name: string;
  vendor: string;
  category: IntegrationCategory;
  /** What an operator configured. */
  state: IntegrationState;
  /**
   * What is actually happening, computed from observed deliveries.
   *
   * Deliberately separate from `state`: an integration marked connected that
   * has delivered nothing for a day is degraded, and echoing the state column
   * back as health would hide exactly the silent failure this product exists to
   * surface.
   */
  health: HealthStatus;
  description: string;
  /**
   * What this integration reads from at the provider — a repository, a
   * workspace. Null on an authorized integration means access was granted but
   * nothing has been chosen yet.
   */
  externalId: string | null;
  /**
   * What this vendor gets pointed at, in the operator's words, or null when it
   * connects by configuring a webhook by hand rather than by authorizing.
   */
  resourceLabel: string | null;
  connectedAt: number | null;
  lastEventAt: number | null;
  /** Null when nothing has ever been delivered — not zero deliveries. */
  eventsProcessed24h: number | null;
  /**
   * Share of deliveries the pipeline itself failed to process.
   *
   * A business failure (a Stripe invoice that did not pay) is not this.
   */
  errorRatePct: number | null;
  /**
   * Deliveries whose business outcome was failure or timeout in the last 24h.
   *
   * Null when nothing has ever been delivered — not zero. Shown as a count,
   * not as the connector's error rate.
   */
  businessFailures24h: number | null;
  ingestLagSeconds: number | null;
  mappedProcesses: string[];
  authType: "oauth" | "github_app" | "api_key" | "connection" | "webhook_handover";
  lastSyncAt: number | null;
  capabilities: { sync: boolean };
  /** Non-secret provider configuration. Credentials are never returned. */
  settings: Record<string, unknown>;
}

export interface Organization {
  id: string;
  name: string;
  slug: string;
  plan: string;
  memberCount: number;
  region: string;
}

export interface TeamMember extends Actor {
  status: "active" | "invited" | "suspended";
  /** Null when the person has never signed in — not the epoch, which renders as 1970. */
  lastActiveAt: number | null;
  /** Null for an invitation that has not been accepted. */
  joinedAt: number | null;
  team: string | null;
  mfaEnabled: boolean;
}

/**
 * The signed-in person, as the API describes them.
 *
 * Narrower than `TeamMember` on purpose. A session knows who you are, which
 * organization you are acting in and what your role permits; it does not know
 * when you joined or when you were last seen, and inventing those to satisfy a
 * wider type would put fabricated values on screen.
 *
 * `permissions` is the same list the API enforces, so the console can hide what
 * would be refused instead of maintaining a second, drifting copy of the rules.
 */
export interface SessionProfile extends Actor {
  organizationId: string;
  /**
   * The workspace this session belongs to, as the API names it.
   *
   * Null only if it could not be read. The console used to take this from the
   * mock list, which meant someone who had just created "Contoso" was shown
   * "Acme Corporation" in their own sidebar.
   */
  organization: Organization | null;
  team: string | null;
  mfaEnabled: boolean;
  emailVerified: boolean;
  permissions: PermissionKey[];
}

export type PermissionKey =
  | "processes.view"
  | "processes.edit"
  | "signals.view"
  | "signals.acknowledge"
  | "recommendations.view"
  | "recommendations.approve"
  | "simulations.run"
  | "integrations.manage"
  | "members.manage"
  | "billing.manage"
  | "security.manage"
  | "audit.view"
  | "api-keys.manage";

export interface PermissionRow {
  key: PermissionKey;
  label: string;
  group: string;
  description: string;
  roles: Record<Role, boolean>;
}

export type AuditStatus = "success" | "failure" | "denied";

export interface AuditEntry {
  id: string;
  /** Epoch ms. Named for what it records — when the action happened. */
  occurredAt: number;
  /** Null for an attempt that never resolved to an account, e.g. a bad sign-in. */
  actorEmail: string | null;
  actorName: string;
  actorUserId: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  ip: string | null;
  userAgent: string | null;
  requestId: string | null;
  status: AuditStatus;
  metadata: Record<string, string>;
}

/** A page of the trail, with the total behind it so the console can say "of 4,182". */
export interface AuditLogPage {
  items: AuditEntry[];
  total: number;
  nextCursor: string | null;
  hasMore: boolean;
}

export type NotificationKind =
  | "critical-signal"
  | "recommendation"
  | "simulation-complete"
  | "integration-failure"
  | "sla-risk"
  | "system-alert";

export interface AppNotification {
  id: string;
  kind: NotificationKind;
  title: string;
  body: string;
  createdAt: number;
  /** When it was read, or null. Carries more than a boolean and costs nothing. */
  readAt: number | null;
  href: string;
}

export interface ApiKey {
  id: string;
  name: string;
  prefix: string;
  createdAt: number;
  lastUsedAt: number | null;
  scopes: string[];
  expiresAt: number | null;
  /** Set once the credential is revoked; a revoked key stays listed so audit rows still resolve. */
  revokedAt: number | null;
}

/** How a delivery is shaped for its destination. */
export type WebhookFormat = "generic" | "slack" | "teams";

export interface Webhook {
  id: string;
  /** Human label, so a list of URLs is readable. Defaults to the host. */
  name: string;
  format: WebhookFormat;
  urlHost: string;
  events: string[];
  state: "active" | "paused" | "failing";
  lastDeliveryAt: number | null;
  /**
   * Two counters rather than a rate.
   *
   * A percentage cannot be updated concurrently without losing writes; two
   * counters can. The console divides them, and shows nothing when both are
   * zero rather than reporting 0% success for a webhook that has never fired.
   */
  deliverySuccess: number;
  deliveryFailure: number;
}
