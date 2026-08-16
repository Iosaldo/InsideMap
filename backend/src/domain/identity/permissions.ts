/**
 * Role-based access control.
 *
 * The matrix is data, in one place, and the guard reads it. Scattering
 * `if (role === "admin")` through controllers is how a system ends up with an
 * endpoint whose authorization nobody can state without reading it.
 *
 * The five roles and the permission keys mirror the console's
 * `src/types/organization.ts` exactly, because the console renders this matrix on
 * its settings page. Two copies that can disagree would let the interface promise
 * an access rule the server does not enforce — the worst possible direction for
 * that disagreement to run.
 */

export type Role = "owner" | "admin" | "operator" | "analyst" | "viewer";

export type Permission =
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

export interface PermissionDefinition {
  key: Permission;
  label: string;
  group: string;
  description: string;
  roles: Record<Role, boolean>;
}

const ALL: Role[] = ["owner", "admin", "operator", "analyst", "viewer"];

/** Builds a role map from the roles that hold the permission. */
function granted(...roles: Role[]): Record<Role, boolean> {
  return Object.fromEntries(ALL.map((role) => [role, roles.includes(role)])) as Record<
    Role,
    boolean
  >;
}

/**
 * The matrix.
 *
 * Two decisions worth stating, because both are the kind that get reversed by
 * accident later:
 *
 * **An analyst may run simulations but may not approve anything.** Simulation is
 * how you find out whether a change is safe; gating it behind approval rights
 * would mean the people who investigate cannot investigate.
 *
 * **Every role can read the audit log except viewer.** An audit trail that only
 * administrators can read protects administrators. The people whose work it
 * records should be able to see what it says about them.
 */
export const PERMISSION_MATRIX: readonly PermissionDefinition[] = Object.freeze([
  {
    key: "processes.view",
    label: "View processes",
    group: "Monitor",
    description: "Read process health, metrics and topology.",
    roles: granted("owner", "admin", "operator", "analyst", "viewer"),
  },
  {
    key: "processes.edit",
    label: "Configure processes",
    group: "Monitor",
    description: "Set SLA targets, ownership and business impact.",
    roles: granted("owner", "admin"),
  },
  {
    key: "signals.view",
    label: "View signals",
    group: "Act",
    description: "Read detected signals and their evidence.",
    roles: granted("owner", "admin", "operator", "analyst", "viewer"),
  },
  {
    key: "signals.acknowledge",
    label: "Acknowledge signals",
    group: "Act",
    description: "Take ownership of a signal, or mute an expected condition.",
    roles: granted("owner", "admin", "operator"),
  },
  {
    key: "recommendations.view",
    label: "View recommendations",
    group: "Act",
    description: "Read proposed changes and the evidence behind them.",
    roles: granted("owner", "admin", "operator", "analyst", "viewer"),
  },
  {
    key: "recommendations.approve",
    label: "Approve recommendations",
    group: "Act",
    description: "Record the decision to apply or reject a proposal.",
    roles: granted("owner", "admin"),
  },
  {
    key: "simulations.run",
    label: "Run simulations",
    group: "Act",
    description: "Project the effect of a change before it is applied.",
    roles: granted("owner", "admin", "operator", "analyst"),
  },
  {
    key: "integrations.manage",
    label: "Manage integrations",
    group: "Configure",
    description: "Connect, reconfigure and disconnect source systems.",
    roles: granted("owner", "admin"),
  },
  {
    key: "members.manage",
    label: "Manage members",
    group: "Configure",
    description: "Invite people, change roles and suspend accounts.",
    roles: granted("owner", "admin"),
  },
  {
    key: "billing.manage",
    label: "Manage billing",
    group: "Configure",
    description: "Change the plan and the payment method.",
    roles: granted("owner"),
  },
  {
    key: "audit.view",
    label: "View audit log",
    group: "Configure",
    description: "Read the record of who did what in this workspace.",
    roles: granted("owner", "admin", "operator", "analyst"),
  },
  {
    key: "api-keys.manage",
    label: "Manage API keys",
    group: "Configure",
    description: "Issue and revoke ingestion credentials.",
    roles: granted("owner", "admin"),
  },
]);

const BY_KEY = new Map(PERMISSION_MATRIX.map((entry) => [entry.key, entry] as const));

export function roleHasPermission(role: Role, permission: Permission): boolean {
  return BY_KEY.get(permission)?.roles[role] ?? false;
}

/** Every permission a role holds, for the token claim and the console's UI. */
export function permissionsFor(role: Role): Permission[] {
  return PERMISSION_MATRIX.filter((entry) => entry.roles[role]).map((entry) => entry.key);
}
