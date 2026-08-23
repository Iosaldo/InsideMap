import { Controller, Delete, Get, HttpCode, Param, Post, Query, Req } from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { z } from "zod";

import {
  IntegrationsService,
  type ConnectivityReport,
  type IntegrationView,
} from "./integrations.service";
import { AllowPrincipals, RequirePermissions, RequireScopes } from "../auth/decorators";
import { Tenant, type AuthenticatedRequest, type TenantContext } from "../auth/tenant-context";
import { AppError } from "../../common/errors/app-error";
import { success, type SuccessEnvelope } from "../../common/http/envelope";

/**
 * Integrations.
 *
 * No response from this controller contains credential material — not the API
 * key, not its digest, not the webhook signing secret. The integration row
 * references a credential by id and the id is not returned either, because it
 * has no use to a client and is one less thing to correlate.
 *
 * Reads need `integrations.manage` too, rather than a softer view permission:
 * the list discloses which systems an organization has connected, which is
 * infrastructure information rather than operational data.
 */

const csv = <T extends string>(values: readonly T[]) =>
  z
    .string()
    .optional()
    .transform((raw) => (raw ? raw.split(",").map((part) => part.trim()).filter(Boolean) : undefined))
    .pipe(z.array(z.enum(values as [T, ...T[]])).optional());

const listQuerySchema = z.object({
  states: csv(["connected", "degraded", "error", "disconnected"] as const),
  categories: csv([
    "development",
    "communication",
    "payments",
    "databases",
    "cloud",
    "productivity",
  ] as const),
});

const idSchema = z.string().trim().min(1).max(128).regex(/^[A-Za-z0-9_:.-]+$/);

@ApiTags("integrations")
@Controller("integrations")
export class IntegrationsController {
  constructor(private readonly integrations: IntegrationsService) {}

  @Get()
  @RequireScopes("integrations:read")
  @RequirePermissions("integrations.manage")
  @ApiOperation({
    summary: "Connected sources, with their observed delivery health",
    description:
      "`health` is computed from observed deliveries, not from the stored " +
      "state: an integration marked connected that has delivered nothing for a " +
      "day is reported degraded. Figures are null when nothing has ever been " +
      "delivered, never zero.",
  })
  @ApiResponse({ status: 200, description: "Integrations." })
  async list(
    @Tenant() tenant: TenantContext,
    @Query() query: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<IntegrationView[]>> {
    const parsed = listQuerySchema.safeParse(query);
    if (!parsed.success) throw AppError.validation("Invalid integration query", issues(parsed.error));

    return success(await this.integrations.list(tenant.organizationId, parsed.data), meta(request));
  }

  @Get(":id")
  @RequireScopes("integrations:read")
  @RequirePermissions("integrations.manage")
  @ApiOperation({ summary: "One integration" })
  @ApiResponse({ status: 200, description: "The integration." })
  @ApiResponse({ status: 404, description: "No such integration in this organization." })
  async find(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<IntegrationView>> {
    return success(
      await this.integrations.find(tenant.organizationId, identifier(id)),
      meta(request),
    );
  }

  @Post(":id/test")
  @HttpCode(200)
  @RequireScopes("integrations:read")
  @RequirePermissions("integrations.manage")
  @ApiOperation({
    summary: "Report what the platform knows about connectivity",
    description:
      "Not a probe of the provider — the platform holds no outbound credential " +
      "for most of them, and a check that only calls ourselves would always " +
      "pass. Every finding is a statement about observed deliveries.",
  })
  @ApiResponse({ status: 200, description: "Connectivity findings." })
  async test(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<ConnectivityReport>> {
    return success(
      await this.integrations.test(tenant.organizationId, identifier(id)),
      meta(request),
    );
  }

  @Post(":id/connect")
  @HttpCode(200)
  @AllowPrincipals("user")
  @RequireScopes("integrations:write")
  @RequirePermissions("integrations.manage")
  @ApiOperation({
    summary: "Connect, or reconnect",
    description:
      "One operation rather than two: reconnecting is connecting something that " +
      "was disconnected, and two code paths for one transition drift apart.",
  })
  @ApiResponse({ status: 200, description: "The integration, now connected." })
  async connect(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<IntegrationView>> {
    return success(
      await this.integrations.setState(
        tenant.organizationId,
        identifier(id),
        "connected",
        origin(request),
        requireUser(tenant),
      ),
      meta(request),
    );
  }

  @Post(":id/disconnect")
  @HttpCode(200)
  @AllowPrincipals("user")
  @RequireScopes("integrations:write")
  @RequirePermissions("integrations.manage")
  @ApiOperation({
    summary: "Stop accepting deliveries, without deleting anything",
    description: "The credential is left in place so the integration can be reconnected.",
  })
  @ApiResponse({ status: 200, description: "The integration, now disconnected." })
  async disconnect(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<IntegrationView>> {
    return success(
      await this.integrations.setState(
        tenant.organizationId,
        identifier(id),
        "disconnected",
        origin(request),
        requireUser(tenant),
      ),
      meta(request),
    );
  }

  @Delete(":id")
  @HttpCode(204)
  @AllowPrincipals("user")
  @RequireScopes("integrations:write")
  @RequirePermissions("integrations.manage")
  @ApiOperation({
    summary: "Delete an integration",
    description:
      "The credential it referenced is revoked rather than deleted — audit rows " +
      "name it, and deleting it would leave them pointing at nothing. Revocation " +
      "stops it authenticating immediately, which is the part that matters.",
  })
  @ApiResponse({ status: 204, description: "Deleted." })
  @ApiResponse({ status: 404, description: "No such integration in this organization." })
  async remove(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<void> {
    await this.integrations.remove(
      tenant.organizationId,
      identifier(id),
      origin(request),
      requireUser(tenant),
    );
  }
}

function requireUser(tenant: TenantContext): string {
  // `@AllowPrincipals("user")` already refused a machine credential, so this is
  // a guard against the guard being removed rather than an expected path.
  if (!tenant.userId) throw AppError.unauthenticated("This action must be taken by a person.");
  return tenant.userId;
}

function identifier(raw: string): string {
  const parsed = idSchema.safeParse(raw);
  if (!parsed.success) throw AppError.validation("Invalid integration id", issues(parsed.error));
  return parsed.data;
}

function origin(request: AuthenticatedRequest) {
  return {
    ip: request.ip ?? null,
    userAgent:
      typeof request.headers["user-agent"] === "string" ? request.headers["user-agent"] : null,
    requestId:
      typeof request.headers["x-request-id"] === "string" ? request.headers["x-request-id"] : null,
  };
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
