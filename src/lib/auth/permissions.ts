import type { PermissionKey, SessionProfile } from "@/types/organization";
import type { Role } from "@/types/common";

export function hasPermission(
  profile: SessionProfile | null | undefined,
  permission: PermissionKey,
): boolean {
  return profile?.permissions.includes(permission) ?? false;
}

export function hasRole(profile: SessionProfile | null | undefined, role: Role): boolean {
  return profile?.role === role;
}

export function can(
  profile: SessionProfile | null | undefined,
  permission: PermissionKey,
): boolean {
  return hasPermission(profile, permission);
}