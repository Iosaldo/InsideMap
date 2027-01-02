import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import { ApiHeader, ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";

import { IngestionService } from "./ingestion.service";
import {
  isKeptSpan,
  isOtlpSource,
  splitOtlpTraces,
} from "../../domain/events/adapters/otel.adapter";
import { NormalizationError } from "../../domain/events/adapters/source-adapter";
import { Public, RequireScopes } from "../auth/decorators";
import { SlackWebhookGuard } from "../auth/slack-webhook.guard";
import { WebhookGuard } from "../auth/webhook.guard";
import {
  SLACK_URL_VERIFICATION_KEY,
  TENANT_CONTEXT_KEY,
  Tenant,
  type AuthenticatedRequest,
  type TenantContext,
} from "../auth/tenant-context";
import { RateLimitGuard } from "../../common/guards/rate-limit.guard";
import { PublicRateLimitGuard } from "../../common/guards/public-rate-limit.guard";
import { AppError } from "../../common/errors/app-error";
import { success, type SuccessEnvelope } from "../../common/http/envelope";

// shortcut: one sequential insert per span; batch the writes when exports outgrow this.
const MAX_SPANS_PER_EXPORT = 500;

/**
 * Event ingestion.
 *
 * Three doors into the same pipeline:
 *
 *  - `POST /events` for first-party collectors, authenticated by API key;
 *  - `POST /webhooks/:source/:integrationId` for providers that post per
 *    integration (Stripe, GitHub, generic), authenticated by HMAC over the
 *    raw body with a per-integration secret; and
 *  - `POST /webhooks/slack` for Slack Events API, which has one Request URL
 *    per app and identifies the workspace in the body.
 *
 * All converge on `IngestionService.ingest` so that validation, normalization,
 * idempotency and tenancy cannot drift apart between the entry points.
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

  @Post("otlp/v1/traces")
  @UseGuards(RateLimitGuard)
  @RequireScopes("events:write")
  @HttpCode(200)
  @ApiOperation({
    summary: "Receive an OTLP/JSON trace export",
    description:
      "For an OpenTelemetry Collector `otlphttp` exporter with `encoding: json`, " +
      "or an OpenLLMetry / Traceloop SDK pointed at this URL. " +
      "Root spans, error spans and LLM calls (`gen_ai.*`) are stored; other child spans are dropped. " +
      "The `source` stamped on each event is the integration vendor (`otel` or `openllmetry`).",
  })
  @ApiHeader({ name: "X-API-Key", required: true })
  @ApiResponse({ status: 200, description: "Export processed; see `partialSuccess`." })
  @ApiResponse({ status: 401, description: "Missing or invalid API key." })
  async ingestTraces(
    @Tenant() tenant: TenantContext,
    @Body() body: unknown,
  ): Promise<{ partialSuccess?: { rejectedSpans: number; errorMessage: string } }> {
    const kept = splitOtlpTraces(body).filter(isKeptSpan);
    let rejected = Math.max(0, kept.length - MAX_SPANS_PER_EXPORT);
    let errorMessage = rejected ? `More than ${MAX_SPANS_PER_EXPORT} spans in one export` : "";
    const vendor = tenant.integration?.vendor;
    const source = isOtlpSource(vendor) ? vendor : "otel";

    for (const span of kept.slice(0, MAX_SPANS_PER_EXPORT)) {
      try {
        await this.ingestion.ingest(tenant, source, { body: span, headers: {} });
      } catch (error) {
        // Only a bad span is rejected. Anything else fails the request so the
        // collector retries; idempotency absorbs the spans already stored.
        if (!(error instanceof NormalizationError || (error instanceof AppError && error.status < 500))) {
          throw error;
        }
        rejected += 1;
        errorMessage = error.message;
      }
    }

    return rejected ? { partialSuccess: { rejectedSpans: rejected, errorMessage } } : {};
  }

  @Post("webhooks/slack")
  @Public()
  @UseGuards(PublicRateLimitGuard, SlackWebhookGuard, RateLimitGuard)
  @ApiOperation({
    summary: "Receive a Slack Events API delivery",
    description:
      "One Request URL per Slack app. Authenticated by the app Signing Secret " +
      "(`v0:`), then routed by `team_id` to the connected integration. " +
      "`url_verification` is answered here and never stored as an event.",
  })
  @ApiResponse({ status: 200, description: "URL verification challenge echoed." })
  @ApiResponse({ status: 202, description: "Delivery accepted." })
  @ApiResponse({ status: 401, description: "Signature missing, stale, or incorrect." })
  async ingestSlack(
    @Body() body: unknown,
    @Headers() headers: Record<string, string | undefined>,
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) response: Response,
  ): Promise<
    | { challenge: string }
    | SuccessEnvelope<{ eventId: string; duplicate: boolean; processId: string | null }>
  > {
    const challenge = request[SLACK_URL_VERIFICATION_KEY];
    if (challenge) {
      response.status(200);
      return { challenge };
    }

    const tenant = request[TENANT_CONTEXT_KEY];
    if (!tenant) {
      throw AppError.unauthenticated("Tenant context missing — endpoint is not guarded.");
    }

    const result = await this.ingestion.ingest(tenant, "slack", { body, headers });
    response.status(202);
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
