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
  state: IntegrationState;
  health: HealthStatus;
  description: string;
  connectedAt: number;
  lastEventAt: number;
  eventsProcessed24h: number;
  eventsProcessedTotal: number;
  errorRatePct: number;
  ingestLagSeconds: number;
  scopes: string[];
  mappedProcesses: string[];
}

export interface Organization {
  id: string;
  name: string;
  slug: string;
  plan: "Enterprise" | "Business" | "Trial";
  environments: Environment[];
  memberCount: number;
  region: string;
}

export interface TeamMember extends Actor {
  status: "active" | "invited" | "suspended";
  lastActiveAt: number;
  joinedAt: number;
  team: string;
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
  timestamp: number;
  actorEmail: string;
  actorName: string;
  action: string;
  resourceType: string;
  resource: string;
  ip: string;
  location: string;
  status: AuditStatus;
  userAgent: string;
  metadata: Record<string, string>;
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
  read: boolean;
  href: string;
  processName?: string;
}

export interface ApiKey {
  id: string;
  name: string;
  prefix: string;
  createdAt: number;
  lastUsedAt: number | null;
  createdBy: string;
  scopes: string[];
  expiresAt: number | null;
}

export interface Webhook {
  id: string;
  url: string;
  events: string[];
  state: "active" | "paused" | "failing";
  lastDeliveryAt: number;
  successRatePct: number;
}
