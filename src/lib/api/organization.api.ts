import {
  API_KEYS,
  AUDIT_ENTRIES,
  NOTIFICATIONS,
  ORGANIZATIONS,
  PERMISSION_MATRIX,
  TEAM_MEMBERS,
  WEBHOOKS,
} from "@/mocks/organization";
import { PAGE_SIZE } from "@/lib/constants";
import { matchesSearch } from "@/lib/utils";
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
} from "@/types/organization";
import { http, request } from "./client";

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
          environments: ["production"],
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
  return request(() => ORGANIZATIONS);
}

export interface MemberQuery {
  search?: string;
  roles?: Role[];
  statuses?: TeamMember["status"][];
}

export function listMembers(query: MemberQuery = {}): Promise<TeamMember[]> {
  return request(() =>
    TEAM_MEMBERS.filter((member) => {
      if (query.roles?.length && !query.roles.includes(member.role)) return false;
      if (query.statuses?.length && !query.statuses.includes(member.status)) return false;
      return matchesSearch(query.search, member.name, member.email, member.team);
    }),
  );
}

export function getPermissionMatrix(): Promise<PermissionRow[]> {
  return request(() => PERMISSION_MATRIX);
}

export interface AuditQuery {
  search?: string;
  statuses?: AuditStatus[];
  actors?: string[];
  page?: number;
  pageSize?: number;
}

export function listAuditEntries(query: AuditQuery = {}): Promise<Paginated<AuditEntry>> {
  return request(() => {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? PAGE_SIZE;

    const filtered = AUDIT_ENTRIES.filter((entry) => {
      if (query.statuses?.length && !query.statuses.includes(entry.status)) return false;
      if (query.actors?.length && !query.actors.includes(entry.actorEmail)) return false;
      return matchesSearch(
        query.search,
        entry.action,
        entry.resource,
        entry.actorEmail,
        entry.actorName,
        entry.resourceType,
      );
    });

    const start = (page - 1) * pageSize;
    return {
      items: filtered.slice(start, start + pageSize),
      total: filtered.length,
      page,
      pageSize,
      hasMore: start + pageSize < filtered.length,
    };
  });
}

export function listNotifications(): Promise<AppNotification[]> {
  return request(() => [...NOTIFICATIONS].sort((a, b) => b.createdAt - a.createdAt));
}

export function markNotificationRead(id: string): Promise<AppNotification[]> {
  return request(() => {
    const index = NOTIFICATIONS.findIndex((n) => n.id === id);
    if (index >= 0) NOTIFICATIONS[index] = { ...NOTIFICATIONS[index], read: true };
    return [...NOTIFICATIONS].sort((a, b) => b.createdAt - a.createdAt);
  });
}

export function markAllNotificationsRead(): Promise<AppNotification[]> {
  return request(() => {
    NOTIFICATIONS.forEach((notification, index) => {
      NOTIFICATIONS[index] = { ...notification, read: true };
    });
    return [...NOTIFICATIONS].sort((a, b) => b.createdAt - a.createdAt);
  });
}

export function listApiKeys(): Promise<ApiKey[]> {
  return request(() => API_KEYS);
}

export function listWebhooks(): Promise<Webhook[]> {
  return request(() => WEBHOOKS);
}
