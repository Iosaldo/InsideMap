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
    user: {
      id: string;
      email: string;
      name: string;
      avatarTone: number;
      mfaEnabled: boolean;
      emailVerified: boolean;
    };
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
    emailVerified: profile.user.emailVerified,
    permissions: profile.permissions,
  };
}

/** Maps the API plan string onto the console's display union. */
function capitalisePlan(plan: string): Organization["plan"] {
  return plan;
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
}): Promise<{ webhook: Webhook; url: string; signingSecret: string | null }> {
  return http<{ webhook: Webhook; url: string; signingSecret: string | null }>("/webhooks", {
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
 * `enforced` names the settings that currently change behaviour, including
 * retention. Caps for those values come from `entitlements`. `usage` is what
 * the organization has spent against those caps this UTC month.
 */
export interface QuotaUsage {
  used: number;
  limit: number | null;
}

export interface OrganizationSettings {
  organizationId: string;
  timezone: string;
  defaultCurrency: string;
  eventRetentionDays: number;
  signalRetentionDays: number;
  alertMinimumSeverity: string;
  requireMfa: boolean;
  sessionIdleMinutes: number;
  allowedCidrs: string[];
  updatedAt: number;
  enforced: readonly string[];
  entitlements: {
    plan: string;
    effectivePlan?: string;
    status?: string;
    writeAccess?: boolean;
    eventsPerMinute: number;
    eventsPerMonth: number | null;
    members: number | null;
    processes?: number | null;
    integrations: number | null;
    simulationsPerMonth?: number | null;
    eventRetentionDays: number;
    signalRetentionDays: number;
    auditRetentionDays?: number;
    apiAccess?: boolean;
    webhookAccess?: boolean;
    advancedRbac?: boolean;
    sso: boolean;
    scim: boolean;
    customRoles?: boolean;
  };
  usage: {
    members: QuotaUsage;
    processes?: QuotaUsage;
    integrations: QuotaUsage;
    eventsThisMonth: QuotaUsage;
    simulationsThisMonth?: QuotaUsage;
    periodStart: number;
    periodEnd: number;
  };
}

export function getSettings(): Promise<OrganizationSettings> {
  return http<OrganizationSettings>("/settings");
}

export function updateSettings(
  changes: Partial<
    Pick<
      OrganizationSettings,
      "sessionIdleMinutes" | "requireMfa" | "eventRetentionDays" | "signalRetentionDays" | "allowedCidrs"
    >
  >,
): Promise<OrganizationSettings> {
  return http<OrganizationSettings>("/settings", {
    method: "PATCH",
    body: JSON.stringify(changes),
  });
}

export function resetMemberMfa(id: string): Promise<TeamMember> {
  return http<TeamMember>(`/members/${encodeURIComponent(id)}/mfa/reset`, { method: "POST" });
}

export function beginMfaEnrolment(): Promise<{ secret: string; otpauthUrl: string }> {
  return http<{ secret: string; otpauthUrl: string }>("/auth/mfa/enroll", { method: "POST" });
}

export function confirmMfaEnrolment(code: string): Promise<{ backupCodes: string[]; mfaEnabled: boolean }> {
  return http<{ backupCodes: string[]; mfaEnabled: boolean }>("/auth/mfa/confirm", {
    method: "POST",
    body: JSON.stringify({ code }),
  });
}

export function disableMfa(code: string): Promise<{ mfaEnabled: boolean }> {
  return http<{ mfaEnabled: boolean }>("/auth/mfa/disable", {
    method: "POST",
    body: JSON.stringify({ code }),
  });
}
