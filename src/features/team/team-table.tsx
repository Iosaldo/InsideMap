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
  DropdownMenuLabel,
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
import {
  useChangeMemberRole,
  useCurrentUser,
  useMembers,
  useRemoveMember,
  useResetMemberMfa,
} from "@/hooks/use-insight-queries";
import { Can } from "@/components/common/can";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { ApiError } from "@/lib/api/client";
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
  const { data: currentUser } = useCurrentUser();
  const changeRole = useChangeMemberRole();
  const removeMember = useRemoveMember();
  const resetMfa = useResetMemberMfa();

  /** The member a revocation is being confirmed for, or null. */
  const [removing, setRemoving] = useState<TeamMember | null>(null);
  const [resetting, setResetting] = useState<TeamMember | null>(null);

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
                      {member.lastActiveAt === null ? "—" : formatRelative(member.lastActiveAt, now)}
                    </TableCell>

                    <TableCell className="hidden xl:table-cell text-muted-foreground">
                      {member.joinedAt === null ? "Invited" : formatDate(member.joinedAt)}
                    </TableCell>

                    <TableCell>
                      {/*
                        Hidden rather than disabled for somebody who cannot use
                        it. A disabled menu suggests the permission is one click
                        away; absence says it is not theirs. The API refuses it
                        either way — this is courtesy, not security.
                      */}
                      <Can permission="members.manage">
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="icon-xs" aria-label={`Actions for ${member.name}`}>
                            <MoreHorizontal />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent>
                          {/*
                            Role changes, then MFA reset for an account that
                            actually has a factor, then revoke. Resetting your
                            own MFA belongs in security settings.
                          */}
                          <DropdownMenuLabel>Change role</DropdownMenuLabel>
                          {ROLE_OPTIONS.map((option) => (
                            <DropdownMenuItem
                              key={option.value}
                              disabled={option.value === member.role || changeRole.isPending}
                              onSelect={() =>
                                changeRole.mutate(
                                  { id: member.id, role: option.value },
                                  {
                                    onSuccess: () =>
                                      toast.success(`${member.name} is now ${option.label}`),
                                    onError: (error) =>
                                      toast.error("Role not changed", {
                                        description:
                                          error instanceof ApiError
                                            ? (error.detail ?? error.message)
                                            : undefined,
                                      }),
                                  },
                                )
                              }
                            >
                              {option.label}
                            </DropdownMenuItem>
                          ))}
                          {member.mfaEnabled && member.id !== currentUser?.id && (
                            <DropdownMenuItem onSelect={() => setResetting(member)}>
                              Reset MFA
                            </DropdownMenuItem>
                          )}
                          <DropdownMenuSeparator />
                          <DropdownMenuItem destructive onSelect={() => setRemoving(member)}>
                            Revoke access
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                      </Can>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableWrapper>
        </Card>
      )}

      {/*
        One dialog for the whole table rather than one per row: a hundred
        members would otherwise mount a hundred dialogs, and only one can be
        open at a time anyway.
      */}
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={`Revoke access for ${removing?.name ?? ""}?`}
        destructive
        confirmLabel="Revoke access"
        consequence={
          <>
            They lose access immediately and every session they hold is signed
            out — they will not keep working until their token expires.
            <span className="mt-2 block">
              Their history stays: the audit trail still shows what they did and
              what role they held. You can invite them back later.
            </span>
          </>
        }
        onConfirm={async () => {
          if (!removing) return;
          await removeMember.mutateAsync(removing.id);
          toast.success(`${removing.name} no longer has access`);
        }}
      />
      <ConfirmDialog
        open={resetting !== null}
        onOpenChange={(open) => !open && setResetting(null)}
        title={`Reset MFA for ${resetting?.name ?? ""}?`}
        confirmLabel="Reset MFA"
        consequence={
          <>
            Their authenticator and backup codes stop working. Sessions they
            hold in this organization are signed out. The next sign-in asks
            them to enrol a new factor if the organization requires one.
          </>
        }
        onConfirm={async () => {
          if (!resetting) return;
          await resetMfa.mutateAsync(resetting.id);
          toast.success(`MFA cleared for ${resetting.name}`);
        }}
      />
    </div>
  );
}
