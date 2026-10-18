import { describe, expect, it } from "vitest";

import { can, hasPermission, hasRole } from "@/lib/auth/permissions";
import type { SessionProfile } from "@/types/organization";

/**
 * These helpers gate visibility only — the backend is the real enforcement
 * point (spec #9, #26). What must hold here is: a null/undefined profile
 * (signed out, still loading) never grants anything, and the check is exact
 * against the permission list the API sent, not inferred from role name.
 */
function profileWith(permissions: SessionProfile["permissions"], role: SessionProfile["role"] = "operator"): SessionProfile {
  return {
    id: "user_1",
    name: "Test User",
    email: "test@example.com",
    initials: "TU",
    role,
    avatarTone: 0,
    organizationId: "org_1",
    organization: null,
    team: null,
    mfaEnabled: false,
    emailVerified: true,
    permissions,
  };
}

describe("lib/auth/permissions — hasPermission", () => {
  it("denies when the profile is null or undefined", () => {
    expect(hasPermission(null, "recommendations.approve")).toBe(false);
    expect(hasPermission(undefined, "recommendations.approve")).toBe(false);
  });

  it("denies when the permission is absent from the list", () => {
    const profile = profileWith(["processes.view", "signals.view"]);
    expect(hasPermission(profile, "recommendations.approve")).toBe(false);
  });

  it("grants when the permission is present", () => {
    const profile = profileWith(["recommendations.approve"]);
    expect(hasPermission(profile, "recommendations.approve")).toBe(true);
  });

  it("does not grant a permission merely because a related one is present", () => {
    const profile = profileWith(["recommendations.view"]);
    expect(hasPermission(profile, "recommendations.approve")).toBe(false);
  });
});

describe("lib/auth/permissions — hasRole", () => {
  it("denies when the profile is null or undefined", () => {
    expect(hasRole(null, "owner")).toBe(false);
    expect(hasRole(undefined, "owner")).toBe(false);
  });

  it("matches only the exact role", () => {
    const profile = profileWith([], "analyst");
    expect(hasRole(profile, "analyst")).toBe(true);
    expect(hasRole(profile, "owner")).toBe(false);
  });
});

describe("lib/auth/permissions — can", () => {
  it("is equivalent to hasPermission", () => {
    const profile = profileWith(["integrations.manage"]);
    expect(can(profile, "integrations.manage")).toBe(true);
    expect(can(profile, "members.manage")).toBe(false);
    expect(can(null, "integrations.manage")).toBe(false);
  });
});
