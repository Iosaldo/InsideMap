"use client";

import { Fragment } from "react";
import { Check, Minus } from "lucide-react";

import { ErrorState, TableSkeleton } from "@/components/common/states";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { InfoTooltip } from "@/components/ui/overlays";
import { usePermissionMatrix } from "@/hooks/use-insight-queries";
import { cn, groupBy } from "@/lib/utils";
import type { Role } from "@/types/common";

const ROLES: Role[] = ["owner", "admin", "operator", "analyst", "viewer"];

const ROLE_DESCRIPTION: Record<Role, string> = {
  owner: "Full control including billing and workspace deletion.",
  admin: "Everything except billing and workspace deletion.",
  operator: "Can act on signals and run simulations, but cannot approve changes.",
  analyst: "Read plus simulation. Cannot change state that others depend on.",
  viewer: "Read-only across every surface.",
};

/**
 * RBAC matrix.
 *
 * The point of showing this as a grid rather than a list per role is that the
 * interesting question is almost always comparative: "who else can approve a
 * recommendation?" A grid answers that in one glance.
 */
export function PermissionMatrix() {
  const { data, isLoading, error, refetch } = usePermissionMatrix();

  if (isLoading) {
    return (
      <Card>
        <TableSkeleton rows={10} columns={6} />
      </Card>
    );
  }
  if (error) return <ErrorState error={error} onRetry={() => refetch()} />;
  if (!data) return null;

  const groups = groupBy(data, (row) => row.group);

  return (
    <Card className="overflow-hidden">
      <CardHeader>
        <CardTitle>Role permissions</CardTitle>
        <span className="text-2xs text-faint-foreground">
          Permissions are additive and cannot be overridden per member
        </span>
      </CardHeader>

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-xs">
          <thead className="sticky top-0 bg-surface-sunken">
            <tr>
              <th className="h-9 min-w-56 border-b border-border px-3 text-left text-2xs font-semibold uppercase tracking-wider text-faint-foreground">
                Permission
              </th>
              {ROLES.map((role) => (
                <th
                  key={role}
                  className="h-9 w-24 border-b border-l border-border px-2 text-center text-2xs font-semibold uppercase tracking-wider text-faint-foreground"
                >
                  <InfoTooltip content={ROLE_DESCRIPTION[role]}>
                    <span className="cursor-help underline decoration-dotted underline-offset-2">
                      {role}
                    </span>
                  </InfoTooltip>
                </th>
              ))}
            </tr>
          </thead>

          <tbody>
            {Object.entries(groups).map(([group, rows]) => (
              <Fragment key={group}>
                <tr>
                  <td
                    colSpan={ROLES.length + 1}
                    className="border-b border-border bg-surface-inset px-3 py-1.5"
                  >
                    <span className="eyebrow">{group}</span>
                  </td>
                </tr>
                {rows.map((row) => (
                  <tr key={row.key} className="border-b border-border/70 hover:bg-accent/40">
                    <td className="px-3 py-2">
                      <p className="font-medium">{row.label}</p>
                      <p className="mt-0.5 text-2xs text-muted-foreground">{row.description}</p>
                    </td>
                    {ROLES.map((role) => (
                      <td key={role} className="border-l border-border px-2 py-2 text-center">
                        {row.roles[role] ? (
                          <span
                            className="inline-flex size-4 items-center justify-center rounded-full bg-ok-bg text-ok"
                            aria-label="Allowed"
                          >
                            <Check className="size-2.5" strokeWidth={3} />
                          </span>
                        ) : (
                          <span
                            className={cn(
                              "inline-flex size-4 items-center justify-center rounded-full text-faint-foreground",
                            )}
                            aria-label="Not allowed"
                          >
                            <Minus className="size-2.5" />
                          </span>
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
