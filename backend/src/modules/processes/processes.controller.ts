import { Controller, Get, Inject, Param, Query, Req, UseGuards } from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { z } from "zod";

import { ApiKeyGuard, RequireScopes } from "../auth/api-key.guard";
import { Tenant, type AuthenticatedRequest, type TenantContext } from "../auth/tenant-context";
import { AppError } from "../../common/errors/app-error";
import { success, type SuccessEnvelope } from "../../common/http/envelope";
import { requestMeta } from "../../common/http/request-meta";
import {
  buildProcessDomains,
  buildProcessOptions,
} from "../../domain/analytics/processes";
import type {
  ProcessDetailModel,
  ProcessOptionModel,
  ProcessSummaryModel,
} from "../../domain/analytics/read-models";
import { CLOCK, type Clock } from "../../ports";
import { AnalyticsService } from "../analytics/analytics.service";
import { csv, csvFree, parseQuery, resolveWindow, windowSchema } from "../analytics/window";

/**
 * Processes.
 *
 * Every number here is derived from the event log at read time — there is no
 * summary table to fall out of date, and no path by which this endpoint and the
 * detector that fired on the same process can disagree about what happened.
 *
 * Sorting is by attention, not by name, and `unknown` sorts above `normal`: a
 * process nobody can measure is a more urgent question than one measured and
 * found healthy.
 */

const SORTABLE = [
  "name",
  "healthScore",
  "throughputPerMin",
  "errorRatePct",
  "p95DurationMs",
  "volume24h",
  "activeSignals",
] as const;

const listQuerySchema = windowSchema.extend({
  search: z.string().trim().max(200).optional(),
  statuses: csv(["normal", "warning", "critical", "unknown"] as const),
  domains: csvFree,
  // An allow-list, not a free-text column name. The difference between this and
  // `?sort=<anything>` is the difference between an index scan and an injection.
  sort: z.enum(SORTABLE).optional(),
  direction: z.enum(["asc", "desc"]).default("asc"),
});

@ApiTags("processes")
@Controller("processes")
@UseGuards(ApiKeyGuard)
export class ProcessesController {
  constructor(
    private readonly analytics: AnalyticsService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  @Get()
  @RequireScopes("processes:read")
  @ApiOperation({
    summary: "List processes with their observed health",
    description:
      "Includes processes discovered from events but never configured. Hiding " +
      "them would make the platform's central claim — that it finds your " +
      "processes — false.",
  })
  async list(
    @Tenant() tenant: TenantContext,
    @Query() rawQuery: Record<string, string>,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<ProcessSummaryModel[]>> {
    const query = parseQuery(listQuerySchema, rawQuery);
    const window = resolveWindow(query, this.clock.now());

    let summaries = await this.analytics.summaries(tenant.organizationId, window);

    if (query.statuses?.length) {
      summaries = summaries.filter((summary) => query.statuses!.includes(summary.status));
    }
    if (query.domains?.length) {
      summaries = summaries.filter((summary) => query.domains!.includes(summary.domain));
    }
    if (query.search) {
      const needle = query.search.toLowerCase();
      summaries = summaries.filter((summary) =>
        `${summary.name} ${summary.owner} ${summary.ownerTeam} ${summary.domain}`
          .toLowerCase()
          .includes(needle),
      );
    }
    if (query.sort) {
      summaries = sortSummaries(summaries, query.sort, query.direction);
    }

    return success(summaries, requestMeta(request, this.clock.now()));
  }

  @Get("domains")
  @RequireScopes("processes:read")
  @ApiOperation({ summary: "Distinct domains, for the filter bar" })
  async domains(
    @Tenant() tenant: TenantContext,
    @Query() rawQuery: Record<string, string>,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<string[]>> {
    const window = resolveWindow(parseQuery(windowSchema, rawQuery), this.clock.now());
    const summaries = await this.analytics.summaries(tenant.organizationId, window);

    return success(buildProcessDomains(summaries), requestMeta(request, this.clock.now()));
  }

  @Get("options")
  @RequireScopes("processes:read")
  @ApiOperation({
    summary: "Id, name and status only",
    description: "For pickers and filter menus, which do not need full summaries.",
  })
  async options(
    @Tenant() tenant: TenantContext,
    @Query() rawQuery: Record<string, string>,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<ProcessOptionModel[]>> {
    const window = resolveWindow(parseQuery(windowSchema, rawQuery), this.clock.now());
    const summaries = await this.analytics.summaries(tenant.organizationId, window);

    return success(buildProcessOptions(summaries), requestMeta(request, this.clock.now()));
  }

  @Get(":id")
  @RequireScopes("processes:read")
  @ApiOperation({
    summary: "One process, with its series and the decomposition behind its health",
  })
  @ApiResponse({ status: 404, description: "Neither configured nor ever observed." })
  async get(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Query() rawQuery: Record<string, string>,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<ProcessDetailModel>> {
    const window = resolveWindow(parseQuery(windowSchema, rawQuery), this.clock.now());
    const detail = await this.analytics.detail(tenant.organizationId, id, window);

    if (!detail) throw AppError.notFound("process");
    return success(detail, requestMeta(request, this.clock.now()));
  }
}

/**
 * Sorts on a nullable column.
 *
 * Nulls sort last in both directions rather than being read as zero. A process
 * whose latency was never measured is not the fastest process in the estate, and
 * a descending sort that puts it on top would say exactly that.
 */
function sortSummaries(
  summaries: readonly ProcessSummaryModel[],
  key: (typeof SORTABLE)[number],
  direction: "asc" | "desc",
): ProcessSummaryModel[] {
  const sign = direction === "asc" ? 1 : -1;

  return [...summaries].sort((a, b) => {
    const left = a[key];
    const right = b[key];

    if (left === null && right === null) return a.name.localeCompare(b.name);
    if (left === null) return 1;
    if (right === null) return -1;

    if (typeof left === "string" && typeof right === "string") {
      return sign * left.localeCompare(right);
    }
    return sign * (Number(left) - Number(right));
  });
}
