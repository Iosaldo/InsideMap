import { Controller, Get, Inject, Query, Req, UseGuards } from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import { z } from "zod";

import { ApiKeyGuard, RequireScopes } from "../auth/api-key.guard";
import { Tenant, type AuthenticatedRequest, type TenantContext } from "../auth/tenant-context";
import { success, type SuccessEnvelope } from "../../common/http/envelope";
import { requestMeta } from "../../common/http/request-meta";
import { buildProcessSummaries } from "../../domain/analytics/processes";
import { runSearch } from "../../domain/analytics/search";
import type { SearchResultModel } from "../../domain/analytics/read-models";
import { CLOCK, type Clock } from "../../ports";
import { AnalyticsService } from "../analytics/analytics.service";
import { parseQuery, resolveWindow, windowSchema } from "../analytics/window";

/**
 * Federated search across the domains that exist today.
 *
 * Requires read scope on **both** domains it reads. A key holding only
 * `processes:read` gets a 403 rather than a partial result: silently returning
 * fewer groups than the caller expects is how an authorization gap reads as an
 * empty index.
 */
@ApiTags("search")
@Controller("search")
@UseGuards(ApiKeyGuard)
export class SearchController {
  constructor(
    private readonly analytics: AnalyticsService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  @Get()
  @RequireScopes("processes:read", "signals:read")
  @ApiOperation({
    summary: "Search processes, signals and events",
    description:
      "Substring matching, capped per group so one noisy domain cannot crowd " +
      "the others out. Each result names the field it matched on.",
  })
  async search(
    @Tenant() tenant: TenantContext,
    @Query() rawQuery: Record<string, string>,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<SearchResultModel[]>> {
    const query = parseQuery(
      windowSchema.extend({ q: z.string().trim().min(1).max(200) }),
      rawQuery,
    );
    const window = resolveWindow(query, this.clock.now());

    const inputs = await this.analytics.load(tenant.organizationId, window);

    return success(
      runSearch({
        query: query.q,
        processes: buildProcessSummaries(inputs),
        signals: inputs.signals,
        events: inputs.events,
      }),
      requestMeta(request, this.clock.now()),
    );
  }
}
