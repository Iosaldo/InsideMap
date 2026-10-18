import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, Req } from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { z } from "zod";

import {
  OrganizationService,
  type ApiKeyView,
  type OrganizationView,
  type PermissionRowView,
  type SettingsView,
  type TeamMemberView,
} from "./organization.service";
import { AllowPrincipals, RequirePermissions, RequireScopes } from "../auth/decorators";
import { Tenant, type AuthenticatedRequest, type TenantContext } from "../auth/tenant-context";
import { AppError } from "../../common/errors/app-error";
import { success, type SuccessEnvelope } from "../../common/http/envelope";
import type { AuditPage, WebhookView } from "../../ports";

/**
 * Administration: members, permissions, credentials and the audit trail.
 *
 * Four separate `@Controller` paths would be four files repeating the same
 * tenant plumbing; these are one controller because they are one screen area,
 * and each route carries its own permission rather than inheriting a blanket
 * one.
 *
 * Note what is absent: there is no route that writes to the audit log. Its
 * append-only property is protected by there being no handler, not by a check
 * somebody could relax.
 */

const searchSchema = z.object({
  search: z.string().trim().max(200).optional(),
});

const inviteSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(320),
  name: z.string().trim().min(1).max(120),
  role: z.enum(["owner", "admin", "operator", "analyst", "viewer"]),
  team: z.string().trim().max(80).optional(),
});

const roleSchema = z.object({
  role: z.enum(["owner", "admin", "operator", "analyst", "viewer"]),
});

/**
 * Only the enforced settings are accepted.
 *
 * `.strip()` drops unknown keys so a console sending the whole object keeps
 * working. Retention, idle timeout and MFA are the ones that currently change
 * behaviour; a value nothing honours still never reaches the database.
 */
const settingsSchema = z
  .object({
    sessionIdleMinutes: z.coerce.number().int().min(5).max(60 * 24 * 30).optional(),
    requireMfa: z.boolean().optional(),
    eventRetentionDays: z.coerce.number().int().min(1).max(3650).optional(),
    signalRetentionDays: z.coerce.number().int().min(1).max(3650).optional(),
    allowedCidrs: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
  })
  .strip();

const idSchema = z.string().trim().min(1).max(128).regex(/^[A-Za-z0-9_:.-]+$/);

/**
 * A destination for raised signals.
 *
 * `url` is only shape-checked here; whether it is one the platform may actually
 * call — https, not an internal address — is decided in the service, next to the
 * reasoning for it.
 */
const createWebhookSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  url: z.string().trim().url().max(2_048),
  format: z.enum(["generic", "slack", "teams"]),
  events: z.array(z.string().trim().min(1).max(64)).max(20).optional(),
});

const updateWebhookSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    url: z.string().trim().url().max(2_048).optional(),
    format: z.enum(["generic", "slack", "teams"]).optional(),
    events: z.array(z.string().trim().min(1).max(64)).max(20).optional(),
    // `failing` is set by the dispatcher, never by a caller: it records what
    // happened, and letting a client assert it would make it a claim instead.
    state: z.enum(["active", "paused"]).optional(),
  })
  .refine((body) => Object.keys(body).length > 0, "Nothing to update");

const auditQuerySchema = z.object({
  search: z.string().trim().max(200).optional(),
  actions: z
    .string()
    .optional()
    .transform((raw) => (raw ? raw.split(",").map((p) => p.trim()).filter(Boolean) : undefined)),
  statuses: z
    .string()
    .optional()
    .transform((raw) => (raw ? raw.split(",").map((p) => p.trim()).filter(Boolean) : undefined))
    .pipe(z.array(z.enum(["success", "failure", "denied"])).optional()),
  from: z.coerce.number().int().nonnegative().optional(),
  to: z.coerce.number().int().nonnegative().optional(),
  // Bounded so no caller can ask for the whole trail in one request.
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().max(512).optional(),
});

@ApiTags("organization")
@Controller()
export class OrganizationController {
  constructor(private readonly organization: OrganizationService) {}

  @Get("organizations")
  @RequireScopes("members:read")
  @ApiOperation({
    summary: "The organizations this session can act in",
    description:
      "A session is issued for one organization, so this returns one. It is a " +
      "list because a person may hold several memberships and the console " +
      "renders a switcher.",
  })
  @ApiResponse({ status: 200, description: "Organizations." })
  async organizations(
    @Tenant() tenant: TenantContext,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<OrganizationView[]>> {
    return success(await this.organization.organizations(tenant.organizationId), meta(request));
  }

  @Get("members")
  @RequireScopes("members:read")
  @ApiOperation({
    summary: "People with access to this organization",
    description:
      "Every authenticated member may read this: the console renders owner " +
      "names on almost every screen, and hiding them would break attribution " +
      "without protecting anything the tenant does not already know.",
  })
  @ApiResponse({ status: 200, description: "Members." })
  async members(
    @Tenant() tenant: TenantContext,
    @Query() query: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<TeamMemberView[]>> {
    const parsed = searchSchema.safeParse(query);
    if (!parsed.success) throw AppError.validation("Invalid member query", issues(parsed.error));

    return success(
      await this.organization.members(tenant.organizationId, parsed.data.search),
      meta(request),
    );
  }

  @Post("members")
  @HttpCode(201)
  @AllowPrincipals("user")
  @RequireScopes("members:write")
  @RequirePermissions("members.manage")
  @ApiOperation({
    summary: "Invite somebody into the organization",
    description:
      "Creates no credential. A brand-new account is written with no password " +
      "and in the `invited` state, so it cannot be signed into until the person " +
      "sets one — an invitation must never hand somebody an account whose " +
      "password a colleague chose. An address that already has an account gets " +
      "only a membership.",
  })
  @ApiResponse({ status: 201, description: "The new member." })
  @ApiResponse({ status: 409, description: "Already a member of this organization." })
  async invite(
    @Tenant() tenant: TenantContext,
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<TeamMemberView>> {
    const parsed = inviteSchema.safeParse(body);
    if (!parsed.success) throw AppError.validation("Invalid invitation", issues(parsed.error));

    return success(
      await this.organization.invite(actor(tenant, request), {
        email: parsed.data.email,
        name: parsed.data.name,
        role: parsed.data.role,
        team: parsed.data.team ?? null,
      }),
      meta(request),
    );
  }

  @Patch("members/:id")
  @AllowPrincipals("user")
  @RequireScopes("members:write")
  @RequirePermissions("members.manage")
  @ApiOperation({
    summary: "Change somebody's role",
    description:
      "Refuses two things that cannot be undone from inside: demoting the only " +
      "owner, which would leave the organization unmanageable, and changing " +
      "your own role, because the permission needed to change it back is the " +
      "one you would be giving up.",
  })
  @ApiResponse({ status: 200, description: "The updated member." })
  @ApiResponse({ status: 409, description: "Would leave the organization without an owner." })
  async changeRole(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<TeamMemberView>> {
    const parsed = roleSchema.safeParse(body);
    if (!parsed.success) throw AppError.validation("Invalid role", issues(parsed.error));

    return success(
      await this.organization.changeRole(actor(tenant, request), identifier(id), parsed.data.role),
      meta(request),
    );
  }

  @Delete("members/:id")
  @HttpCode(204)
  @AllowPrincipals("user")
  @RequireScopes("members:write")
  @RequirePermissions("members.manage")
  @ApiOperation({
    summary: "Revoke somebody's access",
    description:
      "Soft, so the audit trail still resolves who held what, and immediate: " +
      "every session the person holds is cut in the same operation, rather than " +
      "leaving them inside the tenant until their access token expires.",
  })
  @ApiResponse({ status: 204, description: "Access revoked." })
  @ApiResponse({ status: 409, description: "Would leave the organization without an owner." })
  async removeMember(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<void> {
    await this.organization.removeMember(actor(tenant, request), identifier(id));
  }

  @Post("members/:id/mfa/reset")
  @HttpCode(200)
  @AllowPrincipals("user")
  @RequireScopes("members:write")
  @RequirePermissions("members.manage")
  @ApiOperation({
    summary: "Clear a member's second factor",
    description:
      "They re-enrol on the next sign-in. Sessions they hold in this " +
      "organization are revoked immediately. You cannot reset your own MFA here.",
  })
  @ApiResponse({ status: 200, description: "MFA cleared." })
  @ApiResponse({ status: 409, description: "Own account, or MFA was not enabled." })
  async resetMfa(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<TeamMemberView>> {
    return success(
      await this.organization.resetMfa(actor(tenant, request), identifier(id)),
      meta(request),
    );
  }

  @Get("permissions")
  @RequireScopes("members:read")
  @ApiOperation({
    summary: "The permission matrix the API enforces",
    description:
      "Derived from the authorization table the guard consults, not a copy of " +
      "it. A matrix on screen and an API that refuses the same action cannot " +
      "disagree, because there is only one table.",
  })
  @ApiResponse({ status: 200, description: "One row per permission." })
  permissions(@Req() request: AuthenticatedRequest): SuccessEnvelope<PermissionRowView[]> {
    return success(this.organization.permissions(), meta(request));
  }

  @Get("api-keys")
  @RequireScopes("api-keys:write")
  @RequirePermissions("api-keys.manage")
  @ApiOperation({
    summary: "Machine credentials for this organization",
    description:
      "Never includes the key itself or its digest — the plaintext exists once, " +
      "at creation, and is not recoverable afterwards.",
  })
  @ApiResponse({ status: 200, description: "Credentials, without secret material." })
  async apiKeys(
    @Tenant() tenant: TenantContext,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<ApiKeyView[]>> {
    return success(await this.organization.apiKeysFor(tenant.organizationId), meta(request));
  }

  @Get("webhooks")
  @RequireScopes("integrations:read")
  @RequirePermissions("integrations.manage")
  @ApiOperation({
    summary: "Outbound delivery targets",
    description: "Never includes the signing secret.",
  })
  @ApiResponse({ status: 200, description: "Webhook endpoints." })
  async webhooks(
    @Tenant() tenant: TenantContext,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<WebhookView[]>> {
    return success(await this.organization.webhooksFor(tenant.organizationId), meta(request));
  }

  @Post("webhooks")
  @HttpCode(201)
  @AllowPrincipals("user")
  @RequireScopes("integrations:write")
  @RequirePermissions("integrations.manage")
  @ApiOperation({
    summary: "Register a destination for raised signals",
    description:
      "Slack and Teams both issue an incoming-webhook URL that can be posted " +
      "to directly, so neither needs an OAuth app and InsideMap holds no bot " +
      "token. For a generic receiver a signing secret is minted and returned " +
      "once — no read path carries it afterwards.",
  })
  @ApiResponse({ status: 201, description: "Registered. Carries the signing secret, once." })
  @ApiResponse({ status: 400, description: "Not an https URL, or an address the platform must not call." })
  async createWebhook(
    @Tenant() tenant: TenantContext,
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<{ webhook: WebhookView; url: string; signingSecret: string | null }>> {
    const parsed = createWebhookSchema.safeParse(body);
    if (!parsed.success) throw AppError.validation("Invalid destination", issues(parsed.error));

    return success(
      await this.organization.createWebhook(actor(tenant, request), parsed.data),
      meta(request),
    );
  }

  @Patch("webhooks/:id")
  @HttpCode(200)
  @AllowPrincipals("user")
  @RequireScopes("integrations:write")
  @RequirePermissions("integrations.manage")
  @ApiOperation({
    summary: "Edit a destination, or pause and resume it",
    description: "Setting the state back to active also clears the failure streak.",
  })
  @ApiResponse({ status: 200, description: "The destination, as it now stands." })
  async updateWebhook(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<WebhookView>> {
    const parsed = updateWebhookSchema.safeParse(body);
    if (!parsed.success) throw AppError.validation("Invalid destination", issues(parsed.error));

    return success(
      await this.organization.updateWebhook(actor(tenant, request), id, parsed.data),
      meta(request),
    );
  }

  @Delete("webhooks/:id")
  @HttpCode(204)
  @AllowPrincipals("user")
  @RequireScopes("integrations:write")
  @RequirePermissions("integrations.manage")
  @ApiOperation({ summary: "Remove a destination" })
  @ApiResponse({ status: 204, description: "Removed." })
  async removeWebhook(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<void> {
    await this.organization.removeWebhook(actor(tenant, request), id);
  }

  @Get("settings")
  @RequireScopes("members:read")
  @ApiOperation({
    summary: "What this organization has configured",
    description:
      "`enforced` names the settings that currently change behaviour. The rest " +
      "are stored because the schema models them, and the console shows them as " +
      "not yet applied rather than as switches that work.",
  })
  @ApiResponse({ status: 200, description: "Settings, with the enforced subset named." })
  async settings(
    @Tenant() tenant: TenantContext,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<SettingsView>> {
    return success(await this.organization.settingsFor(tenant.organizationId), meta(request));
  }

  @Patch("settings")
  @AllowPrincipals("user")
  @RequireScopes("members:write")
  @RequirePermissions("security.manage")
  @ApiOperation({
    summary: "Change an enforced setting",
    description:
      "Accepts settings that currently take effect: the session idle timeout, " +
      "whether every member must have a second factor, event/signal retention " +
      "days (clamped to the plan cap), and IP allowlists. The worker deletes " +
      "history older than the effective window. Audit rows are not covered. " +
      "Inbound provider webhooks are not checked against the IP allowlist.",
  })
  @ApiResponse({ status: 200, description: "The updated settings." })
  async updateSettings(
    @Tenant() tenant: TenantContext,
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<SettingsView>> {
    const parsed = settingsSchema.safeParse(body);
    if (!parsed.success) throw AppError.validation("Invalid settings", issues(parsed.error));

    return success(
      await this.organization.updateSettings(actor(tenant, request), parsed.data),
      meta(request),
    );
  }

  @Get("audit")
  @RequireScopes("audit:read")
  @RequirePermissions("audit.view")
  @ApiOperation({
    summary: "Who did what, including refused attempts",
    description:
      "Cursor-paginated and append-only. Denied attempts are recorded alongside " +
      "successes — a log containing only what was permitted cannot answer the " +
      "question anyone actually asks it, which is who tried.",
  })
  @ApiResponse({ status: 200, description: "A page of the trail, with the total behind it." })
  async audit(
    @Tenant() tenant: TenantContext,
    @Query() query: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<AuditPage>> {
    const parsed = auditQuerySchema.safeParse(query);
    if (!parsed.success) throw AppError.validation("Invalid audit query", issues(parsed.error));

    const { limit, cursor, ...filters } = parsed.data;

    return success(
      await this.organization.auditPage(tenant.organizationId, filters, limit, cursor),
      meta(request),
    );
  }
}

/** The acting identity, from the session and never from the body. */
function actor(tenant: TenantContext, request: AuthenticatedRequest) {
  if (!tenant.userId) throw AppError.unauthenticated("This action must be taken by a person.");

  return {
    organizationId: tenant.organizationId,
    actorUserId: tenant.userId,
    origin: {
      ip: request.ip ?? null,
      userAgent:
        typeof request.headers["user-agent"] === "string" ? request.headers["user-agent"] : null,
      requestId:
        typeof request.headers["x-request-id"] === "string" ? request.headers["x-request-id"] : null,
    },
  };
}

function identifier(raw: string): string {
  const parsed = idSchema.safeParse(raw);
  if (!parsed.success) throw AppError.validation("Invalid member id", issues(parsed.error));
  return parsed.data;
}

function issues(error: z.ZodError): string {
  return error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ");
}

function meta(request: AuthenticatedRequest) {
  return {
    requestId: (request.headers["x-request-id"] as string | undefined) ?? "unknown",
    generatedAt: Date.now(),
  };
}
