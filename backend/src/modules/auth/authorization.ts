/**
 * Roles, permissions and the scopes they grant.
 *
 * One table, consulted by the guard, is the whole authorization model. The
 * alternative — role checks written inline in each handler — is how an endpoint
 * ends up enforcing a rule that contradicts the one next to it, and how a new
 * endpoint ends up enforcing nothing at all.
 *
 * The permission vocabulary is the frontend's `PermissionKey` (see
 * `src/types/organization.ts`), so the matrix the console renders on the team
 * page is the same matrix the API enforces rather than a decorative copy.
 */

export const ROLES = ["owner", "admin", "operator", "analyst", "viewer"] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  "processes.view",
  "processes.edit",
  "signals.view",
  "signals.acknowledge",
  "recommendations.view",
  "recommendations.approve",
  "simulations.run",
  "integrations.manage",
  "members.manage",
  "billing.manage",
  "security.manage",
  "audit.view",
  "api-keys.manage",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

/**
 * Scopes are the API-key vocabulary; permissions are the human vocabulary. Both
 * exist because they answer different questions — a key issued to a collector
 * needs `events:write` and nothing else, while a person needs "may approve a
 * recommendation" — and the guard resolves both onto the same set.
 */
export const SCOPES = [
  "events:read",
  "events:write",
  "processes:read",
  "processes:write",
  "signals:read",
  "signals:write",
  "recommendations:read",
  "recommendations:write",
  "simulations:read",
  "simulations:write",
  "integrations:read",
  "integrations:write",
  "members:read",
  "members:write",
  "audit:read",
  "api-keys:write",
  "billing:write",
] as const;
export type Scope = (typeof SCOPES)[number];

const VIEWER: Permission[] = ["processes.view", "signals.view", "recommendations.view"];

const ANALYST: Permission[] = [...VIEWER, "simulations.run"];

const OPERATOR: Permission[] = [...ANALYST, "signals.acknowledge", "processes.edit"];

const ADMIN: Permission[] = [
  ...OPERATOR,
  "recommendations.approve",
  "integrations.manage",
  "members.manage",
  "audit.view",
  "api-keys.manage",
];

/** Owner is admin plus billing and security. It is not a wildcard: `*` is reserved for keys. */
const OWNER: Permission[] = [...ADMIN, "billing.manage", "security.manage"];

export const ROLE_PERMISSIONS: Readonly<Record<Role, readonly Permission[]>> = Object.freeze({
  owner: OWNER,
  admin: ADMIN,
  operator: OPERATOR,
  analyst: ANALYST,
  viewer: VIEWER,
});

/**
 * The scopes each permission implies.
 *
 * Read scopes are attached to the corresponding view permission so that a
 * viewer can call the same list endpoints an integration would, without being
 * handed a write scope by accident.
 */
const PERMISSION_SCOPES: Readonly<Record<Permission, readonly Scope[]>> = Object.freeze({
  "processes.view": ["processes:read", "events:read"],
  "processes.edit": ["processes:write"],
  "signals.view": ["signals:read"],
  "signals.acknowledge": ["signals:write"],
  "recommendations.view": ["recommendations:read"],
  "recommendations.approve": ["recommendations:write"],
  "simulations.run": ["simulations:read", "simulations:write"],
  "integrations.manage": ["integrations:read", "integrations:write"],
  "members.manage": ["members:read", "members:write"],
  "billing.manage": ["billing:write"],
  // Settings already sit on `members:write` for API keys. The human check is
  // the permission: an org admin who can invite is not automatically the
  // security admin.
  "security.manage": ["members:write"],
  "audit.view": ["audit:read"],
  "api-keys.manage": ["api-keys:write"],
});

export function permissionsForRole(role: string): Permission[] {
  return [...(ROLE_PERMISSIONS[role as Role] ?? [])];
}

/** Effective scopes for a role, deduplicated and stable in order. */
export function scopesForRole(role: string): Scope[] {
  const scopes = new Set<Scope>();
  // Every authenticated member may read the members list — the console renders
  // owner names on almost every screen, and hiding them would break attribution
  // without protecting anything the tenant does not already know.
  scopes.add("members:read");

  for (const permission of permissionsForRole(role)) {
    for (const scope of PERMISSION_SCOPES[permission]) scopes.add(scope);
  }

  return [...scopes];
}

export function roleHasPermission(role: string, permission: Permission): boolean {
  return permissionsForRole(role).includes(permission);
}

export function isRole(value: string): value is Role {
  return (ROLES as readonly string[]).includes(value);
}
