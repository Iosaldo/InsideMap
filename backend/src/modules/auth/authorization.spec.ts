import { describe, expect, it } from "vitest";

import { ROLES, permissionsForRole, roleHasPermission, scopesForRole } from "./authorization";

describe("authorization model", () => {
  it("grants strictly more as the role widens", () => {
    // Each role must contain the next one's permissions, so a promotion never
    // takes something away and a demotion never leaves something behind.
    const order = ["viewer", "analyst", "operator", "admin", "owner"] as const;

    for (let i = 1; i < order.length; i += 1) {
      const narrower = new Set(permissionsForRole(order[i - 1]!));
      const wider = new Set(permissionsForRole(order[i]!));
      for (const permission of narrower) expect(wider.has(permission)).toBe(true);
      expect(wider.size).toBeGreaterThan(narrower.size);
    }
  });

  it("keeps write permissions away from read-only roles", () => {
    for (const role of ["viewer", "analyst"] as const) {
      expect(roleHasPermission(role, "signals.acknowledge")).toBe(false);
      expect(roleHasPermission(role, "members.manage")).toBe(false);
      expect(roleHasPermission(role, "api-keys.manage")).toBe(false);
      expect(scopesForRole(role)).not.toContain("signals:write");
    }
  });

  it("reserves billing and security for the owner", () => {
    expect(roleHasPermission("owner", "billing.manage")).toBe(true);
    expect(roleHasPermission("admin", "billing.manage")).toBe(false);
    expect(roleHasPermission("owner", "security.manage")).toBe(true);
    expect(roleHasPermission("admin", "security.manage")).toBe(false);
  });

  it("gives an unknown role nothing beyond the shared baseline", () => {
    // Fail closed: a role string that does not map to anything must not be
    // treated as an administrator by omission.
    expect(permissionsForRole("superuser")).toEqual([]);
    expect(scopesForRole("superuser")).toEqual(["members:read"]);
  });

  it("never derives a wildcard scope from a role", () => {
    // `*` belongs to machine credentials that an operator granted deliberately.
    for (const role of ROLES) expect(scopesForRole(role)).not.toContain("*");
  });
});
