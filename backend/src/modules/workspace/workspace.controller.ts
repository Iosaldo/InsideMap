import { Controller, Get, Inject, Query, Req, UseGuards } from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import { z } from "zod";

import { success, type SuccessEnvelope } from "../../common/http/envelope";
import { requestMeta } from "../../common/http/request-meta";
import { PERMISSION_MATRIX } from "../../domain/identity/permissions";
import { MAX_PAGE_SIZE } from "../../infrastructure/pagination";
import {
  AUDIT_LOG_REPOSITORY,
  CLOCK,
  USER_REPOSITORY,
  type AuditLogRepository,
  type Clock,
  type MemberView,
  type UserRepository,
} from "../../ports";
import { SessionGuard, RequirePermissions, sessionOf, type SessionRequest } from "../auth/session-guard";
import { csv, parseQuery } from "../analytics/window";

/**
 * The workspace: who is in it, what each role may do, and what has been done.
 *
 * Every endpoint is scoped to the organization on the caller's session token.
 * None of them takes an organization id as a parameter, and that is the point —
 * a tenant id a client can supply is a tenant id a client can change.
 */

const memberQuerySchema = z.object({
  search: z.string().trim().max(200).optional(),
  roles: csv(["owner", "admin", "operator", "analyst", "viewer"] as const),
  statuses: csv(["active", "invited", "suspended"] as const),
});

const auditQuerySchema = z.object({
  search: z.string().trim().max(200).optional(),
  statuses: csv(["success", "failure", "denied"] as const),
  from: z.coerce.number().int().nonnegative().optional(),
  to: z.coerce.number().int().nonnegative().optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(50),
});

@ApiTags("workspace")
@Controller()
@UseGuards(SessionGuard)
export class WorkspaceController {
  constructor(
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(AUDIT_LOG_REPOSITORY) private readonly auditLog: AuditLogRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  @Get("members")
  @RequirePermissions("members.manage")
  @ApiOperation({ summary: "People in this workspace and their roles" })
  async members(
    @Query() rawQuery: Record<string, string>,
    @Req() request: SessionRequest,
  ): Promise<SuccessEnvelope<MemberView[]>> {
    const session = sessionOf(request);
    const query = parseQuery(memberQuerySchema, rawQuery);

    let members = await this.users.listMembers(session.organizationId);

    if (query.roles?.length) {
      members = members.filter((member) => query.roles!.includes(member.role));
    }
    if (query.statuses?.length) {
      members = members.filter((member) => query.statuses!.includes(member.status));
    }
    if (query.search) {
      const needle = query.search.toLowerCase();
      members = members.filter((member) =>
        `${member.name} ${member.email} ${member.team}`.toLowerCase().includes(needle),
      );
    }

    return success(members, requestMeta(request, this.clock.now()));
  }

  @Get("permissions")
  @ApiOperation({
    summary: "The permission matrix",
    description:
      "Served rather than duplicated in the client. The console renders this " +
      "table on its settings page, and a second copy would be free to promise " +
      "an access rule the server does not enforce.",
  })
  async permissions(
    @Req() request: SessionRequest,
  ): Promise<SuccessEnvelope<typeof PERMISSION_MATRIX>> {
    // Readable by anyone with a session: it describes the rules, not the data.
    // Hiding it would tell a viewer nothing useful and cost them the ability to
    // understand why an action is unavailable.
    return success(PERMISSION_MATRIX, requestMeta(request, this.clock.now()));
  }

  @Get("audit")
  @RequirePermissions("audit.view")
  @ApiOperation({
    summary: "Who did what, newest first",
    description:
      "Cursor-paginated and append-only. Failures and denials appear alongside " +
      "successes: a log of everything that worked cannot answer the question an " +
      "audit log is usually opened to settle.",
  })
  async audit(
    @Query() rawQuery: Record<string, string>,
    @Req() request: SessionRequest,
  ) {
    const session = sessionOf(request);
    const query = parseQuery(auditQuerySchema, rawQuery);

    const page = await this.auditLog.list({
      organizationId: session.organizationId,
      search: query.search,
      statuses: query.statuses,
      from: query.from,
      to: query.to,
      cursor: query.cursor,
      limit: query.limit,
    });

    return success(page.items, {
      ...requestMeta(request, this.clock.now()),
      pagination: {
        nextCursor: page.nextCursor,
        hasMore: page.hasMore,
        limit: query.limit,
      },
    });
  }

  @Get("organizations")
  @ApiOperation({
    summary: "Workspaces this person belongs to",
    description: "Drives the switcher. Only memberships, never the tenant list.",
  })
  async organizations(@Req() request: SessionRequest) {
    const session = sessionOf(request);
    const memberships = await this.users.membershipsOf(session.userId);

    return success(
      memberships
        .filter((membership) => membership.status === "active")
        .map((membership) => ({
          id: membership.organizationId,
          role: membership.role,
          team: membership.team,
          joinedAt: membership.joinedAt,
        })),
      requestMeta(request, this.clock.now()),
    );
  }
}
