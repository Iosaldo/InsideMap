import { Controller, Get, Inject, Param, Query, Req, UseGuards } from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";

import { ApiKeyGuard, RequireScopes } from "../auth/api-key.guard";
import { Tenant, type AuthenticatedRequest, type TenantContext } from "../auth/tenant-context";
import { AppError } from "../../common/errors/app-error";
import { success, type SuccessEnvelope } from "../../common/http/envelope";
import { requestMeta } from "../../common/http/request-meta";
import { buildIntegration, buildIntegrations } from "../../domain/analytics/integrations";
import type { IntegrationModel } from "../../domain/analytics/read-models";
import { CLOCK, type Clock } from "../../ports";
import { AnalyticsService } from "../analytics/analytics.service";
import { parseQuery, resolveWindow, windowSchema } from "../analytics/window";

/**
 * Integrations, measured rather than declared.
 *
 * An integration is a source that has delivered events. It is connected because
 * events arrived and disconnected because they stopped — a status that cannot
 * be stale, because nothing stores it.
 *
 * The trade-off, stated rather than hidden: an integration configured but never
 * used does not appear here. It has no observed history, so there is nothing
 * truthful to say about its health.
 */
@ApiTags("integrations")
@Controller("integrations")
@UseGuards(ApiKeyGuard)
export class IntegrationsController {
  constructor(
    private readonly analytics: AnalyticsService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  @Get()
  @RequireScopes("processes:read")
  @ApiOperation({ summary: "Connected sources and their ingestion health" })
  async list(
    @Tenant() tenant: TenantContext,
    @Query() rawQuery: Record<string, string>,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<IntegrationModel[]>> {
    const window = resolveWindow(parseQuery(windowSchema, rawQuery), this.clock.now());
    const events = await this.analytics.windowEvents(tenant.organizationId, window);

    return success(
      buildIntegrations({ events, windowEndMs: window.to }),
      requestMeta(request, this.clock.now()),
    );
  }

  @Get(":id")
  @RequireScopes("processes:read")
  @ApiOperation({ summary: "One source, by its handle" })
  @ApiResponse({ status: 404, description: "No events from that source in the window." })
  async get(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Query() rawQuery: Record<string, string>,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<IntegrationModel>> {
    const window = resolveWindow(parseQuery(windowSchema, rawQuery), this.clock.now());
    const events = await this.analytics.windowEvents(tenant.organizationId, window);
    const forSource = events.filter((event) => event.source === id);

    // Absent rather than an empty shell: reporting a source nobody has ever
    // integrated as "disconnected" would invent a relationship that never existed.
    if (forSource.length === 0) throw AppError.notFound("integration");

    return success(
      buildIntegration(id, forSource, window.to),
      requestMeta(request, this.clock.now()),
    );
  }
}
