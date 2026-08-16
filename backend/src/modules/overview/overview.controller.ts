import { Controller, Get, Inject, Query, Req, UseGuards } from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import { z } from "zod";

import { ApiKeyGuard, RequireScopes } from "../auth/api-key.guard";
import { Tenant, type AuthenticatedRequest, type TenantContext } from "../auth/tenant-context";
import { success, type SuccessEnvelope } from "../../common/http/envelope";
import { requestMeta } from "../../common/http/request-meta";
import {
  buildEmergingRisks,
  buildOperationalHealth,
  buildOverviewKpis,
} from "../../domain/analytics/overview";
import { buildProcessSummaries, processIdFromScopeKey } from "../../domain/analytics/processes";
import { bucketEvents, MAX_BUCKETS } from "../../domain/analytics/timeline";
import type {
  EmergingRiskModel,
  EventBucketModel,
  MetricModel,
  OperationalHealthModel,
} from "../../domain/analytics/read-models";
import { CLOCK, type Clock } from "../../ports";
import { AnalyticsService } from "../analytics/analytics.service";
import { parseQuery, resolveWindow, windowSchema } from "../analytics/window";

/**
 * The overview.
 *
 * Every figure is an aggregate of the same observations the process endpoints
 * expose. Nothing is measured a second time by a second code path, so the KPI
 * row and the process table cannot drift apart — a class of bug that is
 * otherwise found by a user, in a meeting.
 */
@ApiTags("overview")
@Controller("overview")
@UseGuards(ApiKeyGuard)
export class OverviewController {
  constructor(
    private readonly analytics: AnalyticsService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  @Get("kpis")
  @RequireScopes("processes:read")
  @ApiOperation({
    summary: "Headline metrics for the window, with deltas against the previous one",
  })
  async kpis(
    @Tenant() tenant: TenantContext,
    @Query() rawQuery: Record<string, string>,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<MetricModel[]>> {
    const window = resolveWindow(parseQuery(windowSchema, rawQuery), this.clock.now());
    const inputs = await this.analytics.load(tenant.organizationId, window);

    return success(
      buildOverviewKpis({
        events: inputs.events,
        previousEvents: inputs.previousEvents,
        signals: inputs.signals,
        windowStartMs: window.from,
        windowEndMs: window.to,
      }),
      requestMeta(request, this.clock.now()),
    );
  }

  @Get("health")
  @RequireScopes("processes:read")
  @ApiOperation({
    summary: "Composite health across the estate",
    description:
      "Weighted by configured business impact. Processes that reported nothing " +
      "are excluded from the average and returned by id — averaging them in as " +
      "zero would invent a crisis, and as 100 would hide one.",
  })
  async health(
    @Tenant() tenant: TenantContext,
    @Query() rawQuery: Record<string, string>,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<OperationalHealthModel>> {
    const window = resolveWindow(parseQuery(windowSchema, rawQuery), this.clock.now());
    const inputs = await this.analytics.load(tenant.organizationId, window);

    const summaries = buildProcessSummaries(inputs);

    // The preceding window is scored on its own events, using the same builder,
    // so "previous" means the same thing "current" does.
    const previousSummaries = buildProcessSummaries({
      ...inputs,
      events: inputs.previousEvents,
      previousEvents: [],
      windowStartMs: window.previousFrom,
      windowEndMs: window.from,
    });

    const businessImpact = new Map(
      inputs.configs.map(
        (config) => [processIdFromScopeKey(config.scopeKey), config.businessImpact] as const,
      ),
    );

    return success(
      buildOperationalHealth({
        summaries,
        events: inputs.events,
        previousSummaryScores: new Map(
          previousSummaries.map((summary) => [summary.id, summary.healthScore] as const),
        ),
        businessImpactByProcessId: businessImpact,
        windowStartMs: window.from,
        windowEndMs: window.to,
      }),
      requestMeta(request, this.clock.now()),
    );
  }

  @Get("risks")
  @RequireScopes("processes:read", "signals:read")
  @ApiOperation({
    summary: "Open signals ranked by risk score",
    description:
      "Ranked by the stored score rather than severity alone: severity says how " +
      "bad the class of problem is, the score says how much this one deserves " +
      "the next hour.",
  })
  async risks(
    @Tenant() tenant: TenantContext,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<EmergingRiskModel[]>> {
    const signals = await this.analytics.openSignals(tenant.organizationId);
    return success(buildEmergingRisks(signals), requestMeta(request, this.clock.now()));
  }

  @Get("volume")
  @RequireScopes("processes:read")
  @ApiOperation({ summary: "Estate-wide event volume, bucketed over the window" })
  async volume(
    @Tenant() tenant: TenantContext,
    @Query() rawQuery: Record<string, string>,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<EventBucketModel[]>> {
    const query = parseQuery(
      windowSchema.extend({
        buckets: z.coerce.number().int().min(1).max(MAX_BUCKETS).default(24),
      }),
      rawQuery,
    );
    const window = resolveWindow(query, this.clock.now());

    const events = await this.analytics.windowEvents(tenant.organizationId, window);
    return success(
      bucketEvents(events, window.from, window.to, query.buckets),
      requestMeta(request, this.clock.now()),
    );
  }
}
