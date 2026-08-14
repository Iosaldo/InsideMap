import {
  API_KEYS,
  AUDIT_ENTRIES,
  CURRENT_USER,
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
  PermissionRow,
  TeamMember,
  Webhook,
} from "@/types/organization";
import { request } from "./client";

export function getCurrentUser(): Promise<TeamMember> {
  return request(() => CURRENT_USER);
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
