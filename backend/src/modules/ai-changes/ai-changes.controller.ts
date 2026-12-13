import { Controller, Get, Param, Query, Req } from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import { z } from "zod";

import { AppError } from "../../common/errors/app-error";
import { success, type SuccessEnvelope } from "../../common/http/envelope";
import { RequireScopes } from "../auth/decorators";
import { Tenant, type AuthenticatedRequest, type TenantContext } from "../auth/tenant-context";
import { isActorType } from "../../domain/events/actor";
import { AiImpactService } from "./ai-impact.service";

const listQuery = z.object({
  processId: z.string().trim().max(128).optional(),
  repository: z.string().trim().max(256).optional(),
  actorType: z.string().trim().optional(),
  from: z.coerce.number().optional(),
  to: z.coerce.number().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

const impactQuery = z.object({
  processId: z.string().trim().max(128).optional(),
  from: z.coerce.number().optional(),
  to: z.coerce.number().optional(),
  reworkWindowDays: z.coerce.number().int().min(1).max(90).optional(),
});

@ApiTags("ai-changes")
@Controller("ai")
export class AiChangesController {
  constructor(private readonly impact: AiImpactService) {}

  @Get("changes")
  @RequireScopes("events:read")
  @ApiOperation({ summary: "AI and human GitHub change records" })
  async list(
    @Tenant() tenant: TenantContext,
    @Query() raw: Record<string, string>,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<Awaited<ReturnType<AiImpactService["list"]>>>> {
    const parsed = listQuery.safeParse(raw);
    if (!parsed.success) throw AppError.validation("Invalid AI changes query");
    const actorType = parsed.data.actorType;
    if (actorType !== undefined && !isActorType(actorType)) {
      throw AppError.validation("actorType must be human, ai_agent, automation or unknown");
    }
    return success(
      await this.impact.list({
        organizationId: tenant.organizationId,
        processId: parsed.data.processId,
        repository: parsed.data.repository,
        actorType,
        from: parsed.data.from,
        to: parsed.data.to,
        limit: parsed.data.limit,
      }),
      meta(request),
    );
  }

  @Get("changes/:id/chain")
  @RequireScopes("events:read")
  @ApiOperation({ summary: "PR → review → merge → deploy chain for one change" })
  async chain(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<Awaited<ReturnType<AiImpactService["chain"]>>>> {
    return success(await this.impact.chain(tenant.organizationId, id), meta(request));
  }

  @Get("changes/:id")
  @RequireScopes("events:read")
  @ApiOperation({ summary: "One AI change record" })
  async get(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<Awaited<ReturnType<AiImpactService["chain"]>>["change"]>> {
    const chain = await this.impact.chain(tenant.organizationId, id);
    return success(chain.change, meta(request));
  }

  @Get("impact")
  @RequireScopes("events:read")
  @ApiOperation({
    summary: "AI vs human impact metrics",
    description:
      "Unknown is reported separately and never as zero. AI vs human comparison is hidden when n < 10.",
  })
  async metrics(
    @Tenant() tenant: TenantContext,
    @Query() raw: Record<string, string>,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<Awaited<ReturnType<AiImpactService["impact"]>>>> {
    const parsed = impactQuery.safeParse(raw);
    if (!parsed.success) throw AppError.validation("Invalid AI impact query");
    return success(
      await this.impact.impact(tenant.organizationId, {
        processId: parsed.data.processId,
        from: parsed.data.from,
        to: parsed.data.to,
        reworkWindowDays: parsed.data.reworkWindowDays,
      }),
      meta(request),
    );
  }
}

function meta(request: AuthenticatedRequest) {
  return {
    requestId: (request.headers["x-request-id"] as string | undefined) ?? "unknown",
    generatedAt: Date.now(),
  };
}
