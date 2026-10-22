import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { z } from "zod";

import { AppError } from "../../../common/errors/app-error";
import { success, type SuccessEnvelope } from "../../../common/http/envelope";
import type { MlPredictionKind, MlPredictionRecord } from "../../../ports";
import { RequireScopes } from "../../auth/decorators";
import {
  Tenant,
  type AuthenticatedRequest,
  type TenantContext,
} from "../../auth/tenant-context";
import { MlService, type MlHealthReport } from "./ml.service";
import { AiRateLimitGuard } from "../governance/ai-rate-limit.guard";

/**
 * HTTP surface for the predictive layer.
 *
 * Reads (health, latest, list) require `signals:read` so the chat assistant
 * can quote scores with no extra credentials. Writes (refresh) require
 * `signals:write` because they consume ML compute and persist new rows —
 * the same bar as acknowledging a signal. Responses are standard
 * envelopes; retrieval returns stored snapshots rather than live model
 * calls, so an operator can tell exactly which model version produced a
 * figure the assistant is quoting.
 */

const refreshSlaRiskSchema = z.object({
  processId: z.string().min(1),
  slaTargetMs: z.number().int().positive().optional(),
});

const refreshAnomaliesSchema = z.object({
  bucketMinutes: z.coerce.number().int().min(1).max(60 * 24).optional(),
});

const refreshForecastSchema = z.object({
  bucketMinutes: z.coerce.number().int().min(1).max(60 * 24).optional(),
  horizonBuckets: z.coerce.number().int().min(1).max(168).optional(),
});

const refreshConformanceSchema = z.object({
  processId: z.string().min(1),
});

const listSchema = z.object({
  kinds: z
    .string()
    .optional()
    .transform((raw) => (raw ? raw.split(",").map((p) => p.trim()).filter(Boolean) : undefined))
    .pipe(
      z
        .array(z.enum(["sla-risk", "anomaly-series", "forecast", "conformance"]))
        .optional(),
    ),
  processId: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

const latestSchema = z.object({
  kind: z.enum(["sla-risk", "anomaly-series", "forecast", "conformance"]),
  processId: z.string().min(1).optional(),
});

@ApiTags("ai")
@Controller("ai/ml")
@UseGuards(AiRateLimitGuard)
export class MlController {
  constructor(private readonly ml: MlService) {}

  @Get("health")
  @RequireScopes("signals:read")
  @ApiOperation({
    summary: "Status of the predictive ML micro-service",
    description:
      "Reports whether the Python ML service is reachable and which models " +
      "are currently loaded (name, version, framework). Never 500s on a dead " +
      "service — returns `available:false` with a reason so a console can " +
      "render a clear 'predictive layer offline' state.",
  })
  async health(
    @Tenant() _tenant: TenantContext,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<MlHealthReport>> {
    return success(await this.ml.health(), meta(request));
  }

  @Post("refresh/sla-risk")
  @RequireScopes("signals:write")
  @ApiOperation({
    summary: "Compute and cache an SLA-risk snapshot for one process",
    description:
      "Pulls the last 24h of events for the process from the Node event " +
      "store, ships them to the ML service, and persists the result as an " +
      "immutable `MlPrediction` row. Returns the stored snapshot.",
  })
  @ApiResponse({ status: 503, description: "ML service disabled or unreachable." })
  async refreshSlaRisk(
    @Tenant() tenant: TenantContext,
    @Body() rawBody: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<MlPredictionRecord>> {
    const parsed = refreshSlaRiskSchema.safeParse(rawBody);
    if (!parsed.success) throw badRequest(parsed.error);

    const record = await this.ml.refreshSlaRisk(tenant.organizationId, parsed.data.processId, {
      ...(parsed.data.slaTargetMs !== undefined ? { slaTargetMs: parsed.data.slaTargetMs } : {}),
    });
    return success(record, meta(request));
  }

  @Post("refresh/anomalies")
  @RequireScopes("signals:write")
  @ApiOperation({ summary: "Compute and cache an anomaly-series snapshot for this tenant" })
  async refreshAnomalies(
    @Tenant() tenant: TenantContext,
    @Body() rawBody: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<MlPredictionRecord>> {
    const parsed = refreshAnomaliesSchema.safeParse(rawBody);
    if (!parsed.success) throw badRequest(parsed.error);

    const record = await this.ml.refreshAnomalies(
      tenant.organizationId,
      parsed.data.bucketMinutes,
    );
    return success(record, meta(request));
  }

  @Post("refresh/forecast")
  @RequireScopes("signals:write")
  @ApiOperation({ summary: "Compute and cache a forecast snapshot for this tenant" })
  async refreshForecast(
    @Tenant() tenant: TenantContext,
    @Body() rawBody: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<MlPredictionRecord>> {
    const parsed = refreshForecastSchema.safeParse(rawBody);
    if (!parsed.success) throw badRequest(parsed.error);

    const record = await this.ml.refreshForecast(
      tenant.organizationId,
      parsed.data.bucketMinutes,
      parsed.data.horizonBuckets,
    );
    return success(record, meta(request));
  }

  @Post("refresh/conformance")
  @RequireScopes("signals:write")
  @ApiOperation({ summary: "Compute and cache a conformance snapshot for one process" })
  async refreshConformance(
    @Tenant() tenant: TenantContext,
    @Body() rawBody: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<MlPredictionRecord>> {
    const parsed = refreshConformanceSchema.safeParse(rawBody);
    if (!parsed.success) throw badRequest(parsed.error);

    const record = await this.ml.refreshConformance(tenant.organizationId, parsed.data.processId);
    return success(record, meta(request));
  }

  @Get("predictions")
  @RequireScopes("signals:read")
  @ApiOperation({ summary: "List cached ML predictions for this tenant" })
  async list(
    @Tenant() tenant: TenantContext,
    @Query() rawQuery: Record<string, string>,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<MlPredictionRecord[]>> {
    const parsed = listSchema.safeParse(rawQuery);
    if (!parsed.success) throw badRequest(parsed.error);

    const records = await this.ml.list(tenant.organizationId, {
      ...(parsed.data.kinds ? { kinds: parsed.data.kinds as MlPredictionKind[] } : {}),
      ...(parsed.data.processId !== undefined ? { processId: parsed.data.processId } : {}),
      ...(parsed.data.limit !== undefined ? { limit: parsed.data.limit } : {}),
    });
    return success(records, {
      ...meta(request),
      pagination: {
        nextCursor: null,
        hasMore: records.length === (parsed.data.limit ?? 20),
        limit: parsed.data.limit ?? 20,
      },
    });
  }

  @Get("predictions/latest")
  @RequireScopes("signals:read")
  @ApiOperation({
    summary: "Latest cached prediction for a (kind, process) scope",
    description:
      "Hot-path read for the chat assistant and the dashboard: returns the " +
      "most recent snapshot without triggering a re-computation.",
  })
  @ApiResponse({ status: 404, description: "No snapshot of that kind exists yet." })
  async latest(
    @Tenant() tenant: TenantContext,
    @Query() rawQuery: Record<string, string>,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<MlPredictionRecord>> {
    const parsed = latestSchema.safeParse(rawQuery);
    if (!parsed.success) throw badRequest(parsed.error);

    const record = await this.ml.latest(
      tenant.organizationId,
      parsed.data.kind,
      parsed.data.processId,
    );
    if (!record) throw AppError.notFound("ml_prediction");
    return success(record, meta(request));
  }

  @Get("predictions/:id")
  @RequireScopes("signals:read")
  @ApiOperation({ summary: "Fetch one cached ML prediction" })
  async get(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<MlPredictionRecord>> {
    const list = await this.ml.list(tenant.organizationId, { limit: 100 });
    const found = list.find((record) => record.id === id);
    if (!found) throw AppError.notFound("ml_prediction");
    return success(found, meta(request));
  }
}

function badRequest(error: z.ZodError): AppError {
  return AppError.validation(
    "Invalid payload",
    error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; "),
  );
}

function meta(request: AuthenticatedRequest) {
  return {
    requestId: (request.headers["x-request-id"] as string | undefined) ?? "unknown",
    generatedAt: Date.now(),
  };
}
