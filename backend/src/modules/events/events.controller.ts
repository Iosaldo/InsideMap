import { Controller, Get, Inject, Param, Query, Req } from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";

import { RequireScopes } from "../auth/decorators";
import { Tenant, type AuthenticatedRequest, type TenantContext } from "../auth/tenant-context";
import { AppError } from "../../common/errors/app-error";
import { success, type SuccessEnvelope } from "../../common/http/envelope";
import { EVENT_REPOSITORY, type EventRepository } from "../../ports";
import type { CanonicalEvent } from "../../domain/events/canonical-event";

@ApiTags("events")
@Controller("events")
export class EventsController {
  constructor(@Inject(EVENT_REPOSITORY) private readonly events: EventRepository) {}

  @Get()
  @RequireScopes("events:read")
  @ApiOperation({ summary: "List ingested events" })
  async list(
    @Tenant() tenant: TenantContext,
    @Query() query: Record<string, string>,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<CanonicalEvent[]>> {
    const limit = Math.min(Math.max(Number(query.limit ?? 50) || 50, 1), 200);
    const page = await this.events.list({
      organizationId: tenant.organizationId,
      from: query.from ? Number(query.from) : undefined,
      to: query.to ? Number(query.to) : undefined,
      processId: query.processId || undefined,
      sources: query.sources?.split(",").filter(Boolean),
      refs: query.ref?.split(",").filter(Boolean),
      cursor: query.cursor || undefined,
      limit,
    });

    return success(page.items, {
      ...this.meta(request),
      pagination: { nextCursor: page.nextCursor, hasMore: page.hasMore, limit },
    });
  }

  @Get(":id")
  @RequireScopes("events:read")
  @ApiOperation({ summary: "Fetch one ingested event" })
  async get(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<CanonicalEvent>> {
    const event = await this.events.findById(tenant.organizationId, id);
    if (!event) throw AppError.notFound("event");
    return success(event, this.meta(request));
  }

  private meta(request: AuthenticatedRequest) {
    return {
      requestId: (request.headers["x-request-id"] as string | undefined) ?? "unknown",
      generatedAt: Date.now(),
    };
  }
}