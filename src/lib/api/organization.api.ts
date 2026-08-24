import { PAGE_SIZE } from "@/lib/constants";
import type { Paginated, Role } from "@/types/common";
import type {
  ApiKey,
  AppNotification,
  AuditEntry,
  AuditStatus,
  Organization,
  PermissionKey,
  PermissionRow,
  SessionProfile,
  TeamMember,
  Webhook,
  WebhookFormat,
} from "@/types/organization";
import { http, queryString } from "./client";

/**
 * The signed-in person.
 *
 * Live, unlike the rest of this module: it comes from `GET /auth/me`, which is
 * also where the console gets the permission list the API will enforce.
 */
export async function getCurrentUser(): Promise<SessionProfile> {
  const profile = await http<{
    user: { id: string; email: string; name: string; avatarTone: number; mfaEnabled: boolean };
    organization: {
      id: string;
      name: string;
      slug: string;
      plan: string;
      region: string;
    } | null;
    organizationId: string;
    role: Role;
    team: string | null;
    permissions: PermissionKey[];
  }>("/auth/me");

  return {
    id: profile.user.id,
    name: profile.user.name,
    email: profile.user.email,
    initials: initialsOf(profile.user.name, profile.user.email),
    role: profile.role,
    avatarTone: profile.user.avatarTone,
    organizationId: profile.organizationId,
    organization: profile.organization
      ? {
          id: profile.organization.id,
          name: profile.organization.name,
          slug: profile.organization.slug,
          // The API's plan vocabulary is lower-case; the console's labels are not.
          plan: capitalisePlan(profile.organization.plan),
          memberCount: 1,
          region: profile.organization.region,
        }
      : null,
    team: profile.team,
    mfaEnabled: profile.user.mfaEnabled,
    permissions: profile.permissions,
  };
}

/** `trial` → `Trial`, matching the console's `Organization["plan"]` union. */
function capitalisePlan(plan: string): Organization["plan"] {
  const label = plan.charAt(0).toUpperCase() + plan.slice(1).toLowerCase();
  return label === "Enterprise" || label === "Business" ? label : "Trial";
}

/**
 * Two letters for the avatar.
 *
 * Falls back to the email when a name is a single word or empty, so the avatar
 * never renders blank for an account created by an invitation that has not been
 * completed yet.
 */
function initialsOf(name: string, email: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);

  if (parts.length >= 2) return `${parts[0]![0]}${parts[parts.length - 1]![0]}`.toUpperCase();
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return email.slice(0, 2).toUpperCase();
}

export function listOrganizations(): Promise<Organization[]> {
  return http<Organization[]>("/organizations");
}

export interface MemberQuery {
  search?: string;
  roles?: Role[];
  statuses?: TeamMember["status"][];
}

export function listMembers(query: MemberQuery = {}): Promise<TeamMember[]> {
  return http<TeamMember[]>(`/members${queryString(query as Record<string, unknown>)}`);
}

export function getPermissionMatrix(): Promise<PermissionRow[]> {
  return http<PermissionRow[]>("/permissions");
}

export interface AuditQuery {
  search?: string;
  statuses?: AuditStatus[];
  actors?: string[];
  page?: number;
  pageSize?: number;
}

export function listAuditEntries(query: AuditQuery = {}): Promise<Paginated<AuditEntry>> {
  return http<Paginated<AuditEntry>>(
    `/audit${queryString({ ...query, pageSize: query.pageSize ?? PAGE_SIZE })}`,
  );
}

export function listNotifications(): Promise<AppNotification[]> {
  return http<AppNotification[]>("/notifications");
}

export function markNotificationRead(id: string): Promise<AppNotification[]> {
  return http<AppNotification[]>(`/notifications/${encodeURIComponent(id)}/read`, { method: "POST" });
}

export function markAllNotificationsRead(): Promise<AppNotification[]> {
  return http<AppNotification[]>("/notifications/read-all", { method: "POST" });
}

export function listApiKeys(): Promise<ApiKey[]> {
  return http<ApiKey[]>("/api-keys");
}

/**
 * Registers a destination for raised signals.
 *
 * `signingSecret` comes back once for a generic receiver, which verifies the
 * HMAC with it, and is null for Slack and Teams — their incoming-webhook URL is
 * itself the credential, so there is nothing extra to sign with.
 */
export function createWebhook(input: {
  name?: string;
  url: string;
  format: WebhookFormat;
  events?: string[];
}): Promise<{ webhook: Webhook; signingSecret: string | null }> {
  return http<{ webhook: Webhook; signingSecret: string | null }>("/webhooks", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function updateWebhook(
  id: string,
  patch: { name?: string; url?: string; format?: WebhookFormat; events?: string[]; state?: "active" | "paused" },
): Promise<Webhook> {
  return http<Webhook>(`/webhooks/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export function deleteWebhook(id: string): Promise<void> {
  return http<void>(`/webhooks/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export function listWebhooks(): Promise<Webhook[]> {
  return http<Webhook[]>("/webhooks");
}


export interface InviteInput {
  email: string;
  name: string;
  role: Role;
  team?: string;
}

export function inviteMember(input: InviteInput): Promise<TeamMember> {
  return http<TeamMember>("/members", { method: "POST", body: JSON.stringify(input) });
}

export function changeMemberRole(id: string, role: Role): Promise<TeamMember> {
  return http<TeamMember>(`/members/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify({ role }),
  });
}

export function removeMember(id: string): Promise<void> {
  return http<void>(`/members/${encodeURIComponent(id)}`, { method: "DELETE" });
}

/**
 * What the organization has configured, and which of it applies.
 *
 * `enforced` names the settings that currently change behaviour. The console
 * renders the rest as stored-but-not-applied rather than as working switches —
 * a control that persists a value nothing honours is a control that lies.
 */
export interface OrganizationSettings {
  organizationId: string;
  timezone: string;
  defaultCurrency: string;
  eventRetentionDays: number;
  signalRetentionDays: number;
  alertMinimumSeverity: string;
  requireMfa: boolean;
  sessionIdleMinutes: number;
  updatedAt: number;
  enforced: readonly string[];
}

export function getSettings(): Promise<OrganizationSettings> {
  return http<OrganizationSettings>("/settings");
}

export function updateSettings(
  changes: Partial<Pick<OrganizationSettings, "sessionIdleMinutes">>,
): Promise<OrganizationSettings> {
  return http<OrganizationSettings>("/settings", {
    method: "PATCH",
    body: JSON.stringify(changes),
  });
}
