"use client";

import { useCurrentUser } from "@/hooks/use-insight-queries";
import { hasPermission } from "@/lib/auth/permissions";
import type { PermissionKey } from "@/types/organization";

/**
 * Renders its children only when the signed-in person holds a permission.
 *
 * This is a **presentation** decision and nothing more. It hides controls whose
 * use would be refused, which is a courtesy — showing somebody an Approve button
 * that always fails is worse than not showing it. It is not a security boundary
 * and must never be treated as one: the API enforces the same permission on
 * every request, and a person who edits their own JavaScript gains a button that
 * still gets a 403.
 *
 * The permission list comes from `/auth/me`, which the API derives from the same
 * role table its guard consults — so what is hidden here and what is refused
 * there cannot drift apart.
 *
 * While the profile is loading, nothing is rendered. Showing the control
 * optimistically would make it flicker away for a viewer, and showing a
 * disabled one would suggest the permission is grantable by clicking.
 */
export function Can({
  permission,
  children,
  fallback = null,
}: {
  permission: PermissionKey;
  children: React.ReactNode;
  /** What to show instead — usually nothing, sometimes an explanation. */
  fallback?: React.ReactNode;
}) {
  const { data: user, isLoading } = useCurrentUser();

  if (isLoading) return null;
  return hasPermission(user, permission) ? <>{children}</> : <>{fallback}</>;
}

/**
 * The same decision as a value, for places where a component boundary would be
 * awkward — a `disabled` prop, a column definition, a menu item list.
 */
export function useCan(permission: PermissionKey): boolean {
  const { data: user } = useCurrentUser();
  return hasPermission(user, permission);
}
