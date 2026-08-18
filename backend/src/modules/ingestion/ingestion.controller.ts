import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Param,
  Post,
  Req,
  UseGuards,
} from "@nestjs/common";
import { ApiHeader, ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";

import { IngestionService } from "./ingestion.service";
import { Public, RequireScopes } from "../auth/decorators";
import { WebhookGuard } from "../auth/webhook.guard";
import { Tenant, type AuthenticatedRequest, type TenantContext } from "../auth/tenant-context";
import { RateLimitGuard } from "../../common/guards/rate-limit.guard";
import { success, type SuccessEnvelope } from "../../common/http/envelope";

/**
 * Event ingestion.
 *
 * Two doors into the same pipeline:
 *
 *  - `POST /events` for first-party collectors, authenticated by API key; and
 *  - `POST /webhooks/:source/:integrationId` for third-party providers, which
 *    cannot hold our key and instead prove themselves with an HMAC signature.
 *
 * Both converge on `IngestionService.ingest` so that validation, normalization,
 * idempotency and tenancy cannot drift apart between the two entry points.
 */
@ApiTags("ingestion")
@Controller()
export class IngestionController {
  constructor(private readonly ingestion: IngestionService) {}

  @Post("events")
  @UseGuards(RateLimitGuard)
  @RequireScopes("events:write")
  @HttpCode(202)
  @ApiOperation({
    summary: "Ingest an operational event",
    description:
      "Accepts the first-party event envelope. Duplicate deliveries are absorbed: " +
      "re-sending an event with the same source event id returns 202 with duplicate=true " +
      "and produces no second business effect.",
  })
  @ApiHeader({ name: "X-API-Key", required: true })
  @ApiResponse({ status: 202, description: "Event accepted or recognised as a duplicate." })
  @ApiResponse({ status: 401, description: "Missing or invalid API key." })
  @ApiResponse({ status: 422, description: "Body does not satisfy the event schema." })
  async ingestEvent(
    @Tenant() tenant: TenantContext,
    @Body() body: unknown,
    @Headers() headers: Record<string, string | undefined>,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<{ eventId: string; duplicate: boolean; processId: string | null }>> {
    const result = await this.ingestion.ingest(tenant, "generic", { body, headers });
    return success(result, this.meta(request));
  }

  @Post("webhooks/:source/:integrationId")
  // Not unauthenticated: `WebhookGuard` authenticates the delivery by HMAC over
  // the raw body. `@Public()` only opts out of the credential the global guard
  // would otherwise demand, which a third-party provider cannot hold.
  @Public()
  @UseGuards(WebhookGuard, RateLimitGuard)
  @HttpCode(202)
  @ApiOperation({
    summary: "Receive a provider webhook",
    description:
      "The integration handle in the path identifies the integration; the HMAC signature " +
      "over the raw body authenticates it. The handle alone grants nothing.",
  })
  @ApiResponse({ status: 202, description: "Delivery accepted." })
  @ApiResponse({ status: 401, description: "Signature missing, stale, or incorrect." })
  async ingestWebhook(
    @Tenant() tenant: TenantContext,
    @Param("source") source: string,
    @Body() body: unknown,
    @Headers() headers: Record<string, string | undefined>,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<{ eventId: string; duplicate: boolean; processId: string | null }>> {
    const result = await this.ingestion.ingest(tenant, source, { body, headers });
    return success(result, this.meta(request));
  }

  private meta(request: AuthenticatedRequest) {
    return {
      requestId: (request.headers["x-request-id"] as string | undefined) ?? "unknown",
      generatedAt: Date.now(),
    };
  }
}
