import { Controller, Get, Inject, Param, Query, Req, UseGuards } from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { z } from "zod";

import { ApiKeyGuard, RequireScopes } from "../auth/api-key.guard";
import { Tenant, type AuthenticatedRequest, type TenantContext } from "../auth/tenant-context";
import { AppError } from "../../common/errors/app-error";
import { success, type SuccessEnvelope } from "../../common/http/envelope";
import { requestMeta } from "../../common/http/request-meta";
import {
  bucketEvents,
  buildFacets,
  toEventDetail,
  toEventListItem,
  MAX_BUCKETS,
} from "../../domain/analytics/timeline";
import type {
  EventBucketModel,
  EventDetailModel,
  EventFacetsModel,
  EventListItemModel,
} from "../../domain/analytics/read-models";
import { CLOCK, EVENT_REPOSITORY, type Clock, type EventRepository } from "../../ports";
import { MAX_PAGE_SIZE } from "../../infrastructure/pagination";
import { AnalyticsService } from "../analytics/analytics.service";
import { csv, csvFree, parseQuery, resolveWindow, windowSchema } from "../analytics/window";

/**
 * The event stream, read side.
 *
 * Ingestion has its own controller; this one never writes. The separation is
 * deliberate — reading is scoped by `events:read` and writing by `events:write`,
 * so a console credential cannot inject events and a collector credential cannot
 * read the organisation's history.
 */

/** How many correlated events a trace view will show at once. */
const RELATED_LIMIT = 100;

const listQuerySchema = windowSchema.extend({
  search: z.string().trim().max(200).optional(),
  sources: csvFree,
  types: csvFree,
  processIds: csvFree,
  outcomes: csv(["success", "failure", "retry", "timeout", "degraded"] as const),
  severities: csv(["info", "notice", "warning", "error"] as const),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(50),
});

const histogramQuerySchema = windowSchema.extend({
  buckets: z.coerce.number().int().min(1).max(MAX_BUCKETS).default(48),
  processIds: csvFree,
  sources: csvFree,
});

@ApiTags("events")
@Controller("events")
@UseGuards(ApiKeyGuard)
export class EventsController {
  constructor(
    @Inject(EVENT_REPOSITORY) private readonly events: EventRepository,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly analytics: AnalyticsService,
  ) {}

  @Get()
  @RequireScopes("events:read")
  @ApiOperation({
    summary: "List events",
    description:
      "Newest first, cursor-paginated. Offsets are not offered: rows arriving " +
      "between two page fetches would shift every subsequent offset, so a client " +
      "reading page two would silently skip or repeat events.",
  })
  async list(
    @Tenant() tenant: TenantContext,
    @Query() rawQuery: Record<string, string>,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<EventListItemModel[]>> {
    const query = parseQuery(listQuerySchema, rawQuery);
    const window = resolveWindow(query, this.clock.now());

    const page = await this.events.list({
      organizationId: tenant.organizationId,
      from: window.from,
      to: window.to,
      search: query.search,
      sources: query.sources,
      types: query.types,
      processIds: query.processIds,
      outcomes: query.outcomes,
      severities: query.severities,
      cursor: query.cursor,
      limit: query.limit,
    });

    return success(page.items.map(toEventListItem), {
      ...requestMeta(request, this.clock.now()),
      pagination: {
        nextCursor: page.nextCursor,
        hasMore: page.hasMore,
        limit: query.limit,
      },
    });
  }

  @Get("histogram")
  @RequireScopes("events:read")
  @ApiOperation({
    summary: "Event volume over the window",
    description:
      "Fixed-width buckets covering the whole range, including empty ones. A " +
      "series that omits silent intervals draws a continuous line across a gap " +
      "where nothing was reported.",
  })
  async histogram(
    @Tenant() tenant: TenantContext,
    @Query() rawQuery: Record<string, string>,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<EventBucketModel[]>> {
    const query = parseQuery(histogramQuerySchema, rawQuery);
    const window = resolveWindow(query, this.clock.now());

    const events = (await this.analytics.windowEvents(tenant.organizationId, window)).filter(
      (event) =>
        (!query.processIds?.length ||
          (event.processId !== null && query.processIds.includes(event.processId))) &&
        (!query.sources?.length || query.sources.includes(event.source)),
    );

    return success(
      bucketEvents(events, window.from, window.to, query.buckets),
      requestMeta(request, this.clock.now()),
    );
  }

  @Get("facets")
  @RequireScopes("events:read")
  @ApiOperation({
    summary: "Distinct values available to filter on",
    description:
      "Derived from the events present in the window, so the filter bar offers " +
      "what this tenant can actually find rather than what the schema permits.",
  })
  async facets(
    @Tenant() tenant: TenantContext,
    @Query() rawQuery: Record<string, string>,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<EventFacetsModel>> {
    const query = parseQuery(windowSchema, rawQuery);
    const window = resolveWindow(query, this.clock.now());

    const events = await this.analytics.windowEvents(tenant.organizationId, window);
    return success(buildFacets(events), requestMeta(request, this.clock.now()));
  }

  @Get(":id")
  @RequireScopes("events:read")
  @ApiOperation({ summary: "Fetch one event with its payload and correlation group" })
  @ApiResponse({ status: 404, description: "Absent, or belonging to another tenant." })
  async get(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<EventDetailModel>> {
    const event = await this.events.findById(tenant.organizationId, id);
    // Another tenant's event is reported absent, never forbidden: the difference
    // would confirm that the id exists.
    if (!event) throw AppError.notFound("event");

    const related =
      event.correlationId === null
        ? []
        : await this.events.findByCorrelationId(
            tenant.organizationId,
            event.correlationId,
            RELATED_LIMIT,
          );

    return success(
      toEventDetail(
        event,
        related.filter((sibling) => sibling.id !== event.id).map((sibling) => sibling.id),
      ),
      requestMeta(request, this.clock.now()),
    );
  }

  @Get(":id/related")
  @RequireScopes("events:read")
  @ApiOperation({
    summary: "The correlation group this event belongs to",
    description:
      "Oldest first. A correlation group is a trace, and a trace read " +
      "newest-first tells the story backwards.",
  })
  async related(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<EventListItemModel[]>> {
    const event = await this.events.findById(tenant.organizationId, id);
    if (!event) throw AppError.notFound("event");

    // An uncorrelated event is a group of one, not an error: plenty of sources
    // emit events that belong to no wider unit of work.
    if (event.correlationId === null) {
      return success([toEventListItem(event)], requestMeta(request, this.clock.now()));
    }

    const group = await this.events.findByCorrelationId(
      tenant.organizationId,
      event.correlationId,
      RELATED_LIMIT,
    );

    return success(group.map(toEventListItem), requestMeta(request, this.clock.now()));
  }
}
