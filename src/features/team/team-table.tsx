"use client";

import { useState } from "react";
import { MoreHorizontal, ShieldCheck, ShieldX, UserPlus } from "lucide-react";
import { toast } from "sonner";

import { FacetFilter, FilterBar, SearchField } from "@/components/common/filter-bar";
import { EmptyState, ErrorState, TableSkeleton } from "@/components/common/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  InfoTooltip,
} from "@/components/ui/overlays";
import { Avatar } from "@/components/ui/primitives";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableWrapper,
} from "@/components/ui/table";
import { useAppState } from "@/hooks/use-app-state";
import { useMembers } from "@/hooks/use-insight-queries";
import { formatDate, formatRelative } from "@/lib/format";
import type { Role } from "@/types/common";
import type { TeamMember } from "@/types/organization";

const ROLE_OPTIONS: Array<{ value: Role; label: string }> = [
  { value: "owner", label: "Owner" },
  { value: "admin", label: "Admin" },
  { value: "operator", label: "Operator" },
  { value: "analyst", label: "Analyst" },
  { value: "viewer", label: "Viewer" },
];

const STATUS_OPTIONS: Array<{ value: TeamMember["status"]; label: string; tone: "ok" | "warn" | "critical" }> = [
  { value: "active", label: "Active", tone: "ok" },
  { value: "invited", label: "Invited", tone: "warn" },
  { value: "suspended", label: "Suspended", tone: "critical" },
];

const ROLE_VARIANT: Record<Role, "primary" | "info" | "default" | "outline"> = {
  owner: "primary",
  admin: "info",
  operator: "default",
  analyst: "default",
  viewer: "outline",
};

export function TeamTable() {
  const { now } = useAppState();
  const [search, setSearch] = useState("");
  const [roles, setRoles] = useState<Role[]>([]);
  const [statuses, setStatuses] = useState<TeamMember["status"][]>([]);

  const { data, isLoading, error, refetch } = useMembers({ search, roles, statuses });

  const hasFilters = search !== "" || roles.length > 0 || statuses.length > 0;
  const reset = () => {
    setSearch("");
    setRoles([]);
    setStatuses([]);
  };

  return (
    <div className="space-y-3">
      <FilterBar hasFilters={hasFilters} onReset={reset} resultCount={data?.length}>
        <SearchField
          value={search}
          onChange={setSearch}
          placeholder="Search people, emails, teams…"
          className="w-full sm:w-64"
        />
        <FacetFilter label="Role" options={ROLE_OPTIONS} selected={roles} onChange={setRoles} />
        <FacetFilter label="Status" options={STATUS_OPTIONS} selected={statuses} onChange={setStatuses} />
        <Button
          size="sm"
          className="ml-auto"
          onClick={() =>
            toast.info("Invite a member", { description: "An invitation dialog would open here." })
          }
        >
          <UserPlus />
          Invite member
        </Button>
      </FilterBar>

      {isLoading && (
        <Card>
          <TableSkeleton rows={8} columns={6} />
        </Card>
      )}

      {error && <ErrorState error={error} onRetry={() => refetch()} />}

      {data?.length === 0 && (
        <EmptyState
          title="No people match these filters"
          description="Try clearing the role or status filter."
          action={
            <Button size="sm" variant="secondary" onClick={reset}>
              Clear filters
            </Button>
          }
        />
      )}

      {data && data.length > 0 && (
        <Card className="overflow-hidden">
          <TableWrapper>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="min-w-56">Member</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead className="hidden md:table-cell">Team</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="hidden lg:table-cell">MFA</TableHead>
                  <TableHead className="hidden lg:table-cell">Last active</TableHead>
                  <TableHead className="hidden xl:table-cell">Joined</TableHead>
                  <TableHead className="w-8" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.map((member) => (
                  <TableRow key={member.id}>
                    <TableCell>
                      <div className="flex items-center gap-2.5">
                        <Avatar initials={member.initials} tone={member.avatarTone} size="lg" />
                        <div className="min-w-0">
                          <p className="truncate font-medium">{member.name}</p>
                          <p className="truncate font-mono text-2xs text-faint-foreground">
                            {member.email}
                          </p>
                        </div>
                      </div>
                    </TableCell>

                    <TableCell>
                      <Badge variant={ROLE_VARIANT[member.role]} className="capitalize">
                        {member.role}
                      </Badge>
                    </TableCell>

                    <TableCell className="hidden md:table-cell text-muted-foreground">
                      {member.team}
                    </TableCell>

                    <TableCell>
                      <Badge
                        variant={
                          member.status === "active"
                            ? "ok"
                            : member.status === "invited"
                              ? "warn"
                              : "critical"
                        }
                        className="capitalize"
                      >
                        {member.status}
                      </Badge>
                    </TableCell>

                    <TableCell className="hidden lg:table-cell">
                      {member.mfaEnabled ? (
                        <InfoTooltip content="Multi-factor authentication enabled">
                          <ShieldCheck className="size-3.5 text-ok" />
                        </InfoTooltip>
                      ) : (
                        <InfoTooltip content="No second factor configured — this account is a weak point.">
                          <ShieldX className="size-3.5 text-warn" />
                        </InfoTooltip>
                      )}
                    </TableCell>

                    <TableCell className="hidden lg:table-cell text-muted-foreground">
                      {member.lastActiveAt === 0 ? "—" : formatRelative(member.lastActiveAt, now)}
                    </TableCell>

                    <TableCell className="hidden xl:table-cell text-muted-foreground">
                      {formatDate(member.joinedAt)}
                    </TableCell>

                    <TableCell>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="icon-xs" aria-label={`Actions for ${member.name}`}>
                            <MoreHorizontal />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent>
                          <DropdownMenuItem
                            onSelect={() => toast.info(`Change role for ${member.name}`)}
                          >
                            Change role
                          </DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => toast.info(`Reset MFA for ${member.name}`)}>
                            Reset MFA
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            destructive
                            onSelect={() =>
                              toast.warning(`${member.name} would be suspended`, {
                                description: "Suspension is reversible and is recorded in the audit log.",
                              })
                            }
                          >
                            Suspend member
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableWrapper>
        </Card>
      )}
    </div>
  );
}
