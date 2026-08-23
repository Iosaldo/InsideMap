import { Controller, Get, Req } from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";

import {
  OverviewService,
  type EmergingRisk,
  type EventBucket,
  type Kpi,
  type OperationalHealth,
} from "./overview.service";
import { RequireScopes } from "../auth/decorators";
import { Tenant, type AuthenticatedRequest, type TenantContext } from "../auth/tenant-context";
import { success, type SuccessEnvelope } from "../../common/http/envelope";

/**
 * The dashboard's read endpoints.
 *
 * Transport only: parameters in, service out, envelope around it. The scoring
 * rules live in `OverviewService` because they are a claim about the customer's
 * operation, and a claim belongs somewhere it can be tested without an HTTP
 * request.
 */
@ApiTags("overview")
@Controller("overview")
export class OverviewController {
  constructor(private readonly overview: OverviewService) {}

  @Get("kpis")
  @RequireScopes("signals:read")
  @ApiOperation({
    summary: "Dashboard key performance indicators",
    description:
      "A figure whose collector has gone quiet comes back as `value: null` with " +
      "`status: \"unknown\"` and a reason, never as zero.",
  })
  @ApiResponse({ status: 200, description: "Indicators for the last 24 hours." })
  async kpis(
    @Tenant() tenant: TenantContext,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<Kpi[]>> {
    return success(await this.overview.kpis(tenant.organizationId), meta(request));
  }

  @Get("operational-health")
  @RequireScopes("signals:read")
  @ApiOperation({
    summary: "Current operational health",
    description:
      "Returns `score: null` and `status: \"unknown\"` when there is not enough " +
      "observed data to score the window. An organization whose collectors have " +
      "stopped reporting is reported as unknown, never as healthy — treating " +
      "silence as health is the failure this product exists to detect.",
  })
  @ApiResponse({ status: 200, description: "Composite health, or an explicit unknown." })
  async operationalHealth(
    @Tenant() tenant: TenantContext,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<OperationalHealth>> {
    return success(await this.overview.operationalHealth(tenant.organizationId), meta(request));
  }

  @Get("emerging-risks")
  @RequireScopes("signals:read")
  @ApiOperation({
    summary: "Highest priority emerging risks",
    description:
      "Detected deviations ranked for attention. Each carries the confidence of " +
      "the detection; none asserts a cause.",
  })
  @ApiResponse({ status: 200, description: "Active and acknowledged signals, most severe first." })
  async emergingRisks(
    @Tenant() tenant: TenantContext,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<EmergingRisk[]>> {
    return success(await this.overview.emergingRisks(tenant.organizationId), meta(request));
  }

  @Get("event-volume")
  @RequireScopes("events:read")
  @ApiOperation({
    summary: "Event volume for the last 24 hours",
    description:
      "Hourly buckets. An hour with no observations is omitted rather than " +
      "returned as zero, so a gap in collection renders as a gap.",
  })
  @ApiResponse({ status: 200, description: "Hourly buckets, oldest first." })
  async eventVolume(
    @Tenant() tenant: TenantContext,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<EventBucket[]>> {
    return success(await this.overview.eventVolume(tenant.organizationId), meta(request));
  }
}

function meta(request: AuthenticatedRequest) {
  return {
    requestId: (request.headers["x-request-id"] as string | undefined) ?? "unknown",
    generatedAt: Date.now(),
  };
}
