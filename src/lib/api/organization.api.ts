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
<<<<<<< HEAD
import { API_MODE, http, httpWithMeta, notImplemented, request, resolve, toQuery } from "./client";

/**
 * Identity, members, roles and the audit log are served by the API. Credentials
 * and notifications are not: issuing an API key and delivering a notification
 * are write-side workflows nobody has designed yet, and a read endpoint for a
 * domain with no write path would describe an empty table.
 */
function gap(what: string): never {
  return notImplemented(what, `${what} has no endpoint yet.`);
}

/** The API's member view: a person joined to their membership of one workspace. */
interface WireMember {
  id: string;
  userId: string;
  organizationId: string;
  role: Role;
  team: string;
  status: TeamMember["status"];
  joinedAt: number;
  email: string;
  name: string;
  mfaEnabled: boolean;
  lastActiveAt: number | null;
}

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "··";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0]}${parts[parts.length - 1]![0]}`.toUpperCase();
}

/**
 * Avatar tone is derived from the id rather than stored.
 *
 * It is decoration, and asking the API to carry a colour would make a
 * presentation choice into a server concern that then cannot be changed without
 * a deploy.
 */
function toneOf(id: string): number {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) % 997;
  return hash % 6;
}

function toTeamMember(wire: WireMember): TeamMember {
  return {
    id: wire.userId,
    name: wire.name,
    email: wire.email,
    initials: initialsOf(wire.name),
    role: wire.role,
    avatarTone: toneOf(wire.userId),
    status: wire.status,
    lastActiveAt: wire.lastActiveAt ?? 0,
    joinedAt: wire.joinedAt,
    team: wire.team,
    mfaEnabled: wire.mfaEnabled,
  };
}

export function getCurrentUser(): Promise<TeamMember> {
  return resolve(
    () => CURRENT_USER,
    async () => {
      const me = await http<{
        id: string;
        email: string;
        name: string;
        role: Role;
        organizationId: string;
        permissions: string[];
      }>("/auth/me");

      return {
        id: me.id,
        name: me.name,
        email: me.email,
        initials: initialsOf(me.name),
        role: me.role,
        avatarTone: toneOf(me.id),
        status: "active",
        // The session says who is signed in, not when they joined or last used
        // the product. Those belong to the member record, which `listMembers`
        // serves; zero here is the console's existing "unknown" for a timestamp.
        lastActiveAt: 0,
        joinedAt: 0,
        team: "—",
        mfaEnabled: false,
      };
    },
  );
=======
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
    team: profile.team,
    mfaEnabled: profile.user.mfaEnabled,
    permissions: profile.permissions,
  };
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
>>>>>>> origin/main
}

export function listOrganizations(): Promise<Organization[]> {
  return resolve(
    () => ORGANIZATIONS,
    async () => {
      const memberships = await http<
        Array<{ id: string; role: Role; team: string; joinedAt: number }>
      >("/organizations");

      return memberships.map((membership) => ({
        id: membership.id,
        name: membership.id,
        slug: membership.id,
        // Plan, environments, member count and region are billing and topology
        // facts this endpoint does not serve. The switcher needs a name and an
        // id; the rest stays absent rather than invented.
        plan: "Business" as const,
        environments: ["production" as const],
        memberCount: 0,
        region: "—",
      }));
    },
  );
}

export interface MemberQuery {
  search?: string;
  roles?: Role[];
  statuses?: TeamMember["status"][];
}

export function listMembers(query: MemberQuery = {}): Promise<TeamMember[]> {
  return resolve(
    () =>
      TEAM_MEMBERS.filter((member) => {
        if (query.roles?.length && !query.roles.includes(member.role)) return false;
        if (query.statuses?.length && !query.statuses.includes(member.status)) return false;
        return matchesSearch(query.search, member.name, member.email, member.team);
      }),
    async () => {
      const wire = await http<WireMember[]>(
        `/members${toQuery({
          search: query.search,
          roles: query.roles,
          statuses: query.statuses,
        })}`,
      );
      return wire.map(toTeamMember);
    },
  );
}

export function getPermissionMatrix(): Promise<PermissionRow[]> {
  return resolve(
    () => PERMISSION_MATRIX,
    // Served rather than duplicated: a second copy in the client would be free
    // to promise an access rule the server does not enforce.
    () => http<PermissionRow[]>("/permissions"),
  );
}

export interface AuditQuery {
  search?: string;
  statuses?: AuditStatus[];
  actors?: string[];
  page?: number;
  pageSize?: number;
  /** Opaque cursor from a previous page's `nextCursor`. */
  cursor?: string;
}

export function listAuditEntries(query: AuditQuery = {}): Promise<Paginated<AuditEntry>> {
  return resolve(
    () => {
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
    },
    async () => {
      const pageSize = query.pageSize ?? PAGE_SIZE;
      const { data, meta } = await httpWithMeta<WireAuditEntry[]>(
        `/audit${toQuery({
          search: query.search,
          statuses: query.statuses,
          limit: pageSize,
          cursor: query.cursor,
        })}`,
      );

      return {
        items: data.map(toAuditEntry),
        // Cursor-paginated upstream: `total` is what came back, not an estimate
        // of the table, and `page` stays 1 because a cursor has no ordinal.
        total: data.length,
        page: 1,
        pageSize,
        hasMore: meta.pagination?.hasMore ?? false,
        nextCursor: meta.pagination?.nextCursor ?? null,
      };
    },
  );
}

/** The API's audit row. `ip` and `userAgent` are nullable; `location` is not derived. */
interface WireAuditEntry {
  id: string;
  timestamp: number;
  actorEmail: string;
  actorName: string;
  action: string;
  resourceType: string;
  resource: string;
  status: AuditStatus;
  ip: string | null;
  userAgent: string | null;
  metadata: Record<string, string>;
}

function toAuditEntry(wire: WireAuditEntry): AuditEntry {
  return {
    id: wire.id,
    timestamp: wire.timestamp,
    actorEmail: wire.actorEmail,
    actorName: wire.actorName,
    action: wire.action,
    resourceType: wire.resourceType,
    resource: wire.resource,
    status: wire.status,
    ip: wire.ip ?? "—",
    // Geolocation is not derived from the address. Guessing a city from an IP
    // and printing it in an audit record states a fact nobody measured.
    location: "—",
    userAgent: wire.userAgent ?? "—",
    metadata: wire.metadata,
  };
}

export function listNotifications(): Promise<AppNotification[]> {
  if (API_MODE === "http") gap("Notifications");
  return request(() => [...NOTIFICATIONS].sort((a, b) => b.createdAt - a.createdAt));
}

export function markNotificationRead(id: string): Promise<AppNotification[]> {
  if (API_MODE === "http") gap("Notifications");
  return request(() => {
    const index = NOTIFICATIONS.findIndex((n) => n.id === id);
    if (index >= 0) NOTIFICATIONS[index] = { ...NOTIFICATIONS[index], read: true };
    return [...NOTIFICATIONS].sort((a, b) => b.createdAt - a.createdAt);
  });
}

export function markAllNotificationsRead(): Promise<AppNotification[]> {
  if (API_MODE === "http") gap("Notifications");
  return request(() => {
    NOTIFICATIONS.forEach((notification, index) => {
      NOTIFICATIONS[index] = { ...notification, read: true };
    });
    return [...NOTIFICATIONS].sort((a, b) => b.createdAt - a.createdAt);
  });
}

export function listApiKeys(): Promise<ApiKey[]> {
  if (API_MODE === "http") gap("API keys");
  return request(() => API_KEYS);
}

export function listWebhooks(): Promise<Webhook[]> {
  if (API_MODE === "http") gap("Webhooks");
  return request(() => WEBHOOKS);
}
