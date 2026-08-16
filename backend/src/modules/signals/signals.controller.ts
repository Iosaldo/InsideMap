import {
  Controller,
  Get,
  Inject,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { z } from "zod";

import { ApiKeyGuard, RequireScopes } from "../auth/api-key.guard";
import { Tenant, type AuthenticatedRequest, type TenantContext } from "../auth/tenant-context";
import { AppError } from "../../common/errors/app-error";
import { success, type SuccessEnvelope } from "../../common/http/envelope";
import { SIGNAL_REPOSITORY, type SignalRepository } from "../../ports";
import type { Signal, SignalFilters } from "../../domain/signals/signal";

/**
 * The read side of the vertical slice — where a detected signal becomes visible.
 *
 * Filters mirror `SignalFilters` in the frontend's `src/types/signal.ts` so the
 * console's existing query layer maps onto these endpoints without translation.
 */

/** Comma-separated repeatable query params, parsed once and validated strictly. */
const csv = <T extends string>(values: readonly T[]) =>
  z
    .string()
    .optional()
    .transform((raw) => (raw ? raw.split(",").map((part) => part.trim()).filter(Boolean) : undefined))
    .pipe(z.array(z.enum(values as [T, ...T[]])).optional());

const listQuerySchema = z.object({
  search: z.string().trim().max(200).optional(),
  categories: csv([
    "anomaly",
    "latency",
    "failure-risk",
    "capacity",
    "dependency",
    "sla",
    "behavior-change",
  ] as const),
  severities: csv(["low", "medium", "high", "critical"] as const),
  states: csv(["active", "acknowledged", "resolved", "muted"] as const),
  processIds: z
    .string()
    .optional()
    .transform((raw) => (raw ? raw.split(",").map((p) => p.trim()).filter(Boolean) : undefined)),
  minConfidence: z.coerce.number().min(0).max(1).optional(),
  // Bounded so no caller can ask for the whole table.
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

@ApiTags("signals")
@Controller("signals")
@UseGuards(ApiKeyGuard)
export class SignalsController {
  constructor(@Inject(SIGNAL_REPOSITORY) private readonly signals: SignalRepository) {}

  @Get()
  @RequireScopes("signals:read")
  @ApiOperation({
    summary: "List signals",
    description: "Ordered by severity then recency. Always bounded by `limit` (max 200).",
  })
  async list(
    @Tenant() tenant: TenantContext,
    @Query() rawQuery: Record<string, string>,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<Signal[]>> {
    const parsed = listQuerySchema.safeParse(rawQuery);
    if (!parsed.success) {
      throw AppError.validation(
        "Invalid query parameters",
        parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
      );
    }

    const { limit, ...filters } = parsed.data;
    const results = await this.signals.list(
      tenant.organizationId,
      filters as SignalFilters,
      limit,
    );

    return success(results, {
      ...this.meta(request),
      pagination: { nextCursor: null, hasMore: results.length === limit, limit },
    });
  }

  @Get(":id")
  @RequireScopes("signals:read")
  @ApiOperation({ summary: "Fetch one signal with its evidence and hypotheses" })
  @ApiResponse({ status: 404, description: "No signal with that id in this organization." })
  async get(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<Signal>> {
    const signal = await this.signals.findById(tenant.organizationId, id);
    // A signal belonging to another tenant is reported as absent, never as
    // forbidden — the difference would confirm that the id exists.
    if (!signal) throw AppError.notFound("signal");

    return success(signal, this.meta(request));
  }

  @Post(":id/acknowledge")
  @RequireScopes("signals:write")
  @ApiOperation({
    summary: "Acknowledge a signal",
    description:
      "Records that an operator has taken ownership. Acknowledgement survives " +
      "re-detection: the engine updates the signal in place rather than reopening it.",
  })
  async acknowledge(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<Signal>> {
    const signal = await this.signals.findById(tenant.organizationId, id);
    if (!signal) throw AppError.notFound("signal");

    const updated = await this.signals.upsertByFingerprint({
      ...signal,
      state: "acknowledged",
      acknowledgedBy: tenant.apiKeyId,
    });

    return success(updated, this.meta(request));
  }

  private meta(request: AuthenticatedRequest) {
    return {
      requestId: (request.headers["x-request-id"] as string | undefined) ?? "unknown",
      generatedAt: Date.now(),
    };
  }
}
