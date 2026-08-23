import { Body, Controller, Get, HttpCode, Param, Post, Query, Req } from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { z } from "zod";

import { RecommendationsService } from "./recommendations.service";
import { RequirePermissions, RequireScopes, AllowPrincipals } from "../auth/decorators";
import { Tenant, type AuthenticatedRequest, type TenantContext } from "../auth/tenant-context";
import { AppError } from "../../common/errors/app-error";
import { success, type SuccessEnvelope } from "../../common/http/envelope";
import type { RecommendationRecord } from "../../ports";
import type { Signal } from "../../domain/signals/signal";

/**
 * Recommendations, and the decisions taken on them.
 *
 * The read routes need `recommendations.view`; the decision route needs
 * `recommendations.approve` and is restricted to human principals. A long-lived
 * machine key must not be able to approve a change on an organization's behalf —
 * accountability for a commitment belongs to a person, and a key in a CI job is
 * not one.
 */

const csv = <T extends string>(values: readonly T[]) =>
  z
    .string()
    .optional()
    .transform((raw) => (raw ? raw.split(",").map((part) => part.trim()).filter(Boolean) : undefined))
    .pipe(z.array(z.enum(values as [T, ...T[]])).optional());

const listQuerySchema = z.object({
  search: z.string().trim().max(200).optional(),
  statuses: csv(["proposed", "under-review", "approved", "rejected", "implemented"] as const),
  impacts: csv(["low", "medium", "high"] as const),
  efforts: csv(["low", "medium", "high"] as const),
  processIds: z
    .string()
    .optional()
    .transform((raw) => (raw ? raw.split(",").map((p) => p.trim()).filter(Boolean) : undefined)),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

/**
 * The decision body.
 *
 * `actor` is deliberately **not** accepted. The console sends one, and taking
 * it would let any caller file a decision under somebody else's name — the
 * identity comes from the session and nowhere else. `.strip()` drops it
 * silently rather than failing the request, so the existing client keeps
 * working while the field stops meaning anything.
 */
const decisionSchema = z
  .object({
    action: z.enum(["approved", "rejected", "review-requested", "commented"]),
    note: z.string().trim().max(2_000).optional(),
  })
  .strip();

const idSchema = z.string().trim().min(1).max(128).regex(/^[A-Za-z0-9_:.-]+$/);

@ApiTags("recommendations")
@Controller("recommendations")
export class RecommendationsController {
  constructor(private readonly recommendations: RecommendationsService) {}

  @Get()
  @RequireScopes("recommendations:read")
  @RequirePermissions("recommendations.view")
  @ApiOperation({
    summary: "Recommendations, most recent first",
    description:
      "Every projected metric carries an uncertainty band. A projection is a " +
      "forecast, and a forecast rendered as a single number reads as a promise.",
  })
  @ApiResponse({ status: 200, description: "Recommendations matching the filters." })
  async list(
    @Tenant() tenant: TenantContext,
    @Query() query: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<RecommendationView[]>> {
    const parsed = listQuerySchema.safeParse(query);
    if (!parsed.success) {
      throw AppError.validation("Invalid recommendation query", issues(parsed.error));
    }

    const { limit, ...filters } = parsed.data;
    return success(
      (await this.recommendations.list(tenant.organizationId, filters, limit)).map(toView),
      meta(request),
    );
  }

  @Get(":id")
  @RequireScopes("recommendations:read")
  @RequirePermissions("recommendations.view")
  @ApiOperation({ summary: "One recommendation, with its decision trail" })
  @ApiResponse({ status: 200, description: "The recommendation." })
  @ApiResponse({ status: 404, description: "No such recommendation in this organization." })
  async find(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<RecommendationView>> {
    return success(
      toView(await this.recommendations.find(tenant.organizationId, identifier(id))),
      meta(request),
    );
  }

  @Get(":id/evidence")
  @RequireScopes("recommendations:read", "signals:read")
  @RequirePermissions("recommendations.view")
  @ApiOperation({
    summary: "The signals cited as evidence",
    description:
      "Signals that no longer exist are omitted rather than substituted: " +
      "evidence that cannot be produced is not evidence.",
  })
  @ApiResponse({ status: 200, description: "Cited signals." })
  async evidence(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<Signal[]>> {
    return success(
      await this.recommendations.evidence(tenant.organizationId, identifier(id)),
      meta(request),
    );
  }

  @Post(":id/decision")
  @HttpCode(200)
  @AllowPrincipals("user")
  @RequireScopes("recommendations:write")
  @RequirePermissions("recommendations.approve")
  @ApiOperation({
    summary: "Approve, reject, request review, or comment",
    description:
      "The status change and the decision entry are written in one transaction, " +
      "conditional on the recommendation still being in a state the action " +
      "allows. Two simultaneous approvals therefore produce one decision: the " +
      "second is refused with 409 and nothing is written for it. The acting " +
      "identity is taken from the session, never from the body.",
  })
  @ApiResponse({ status: 200, description: "Decision recorded; the updated recommendation." })
  @ApiResponse({ status: 403, description: "The role does not permit deciding." })
  @ApiResponse({ status: 404, description: "No such recommendation in this organization." })
  @ApiResponse({ status: 409, description: "The recommendation is no longer in a state that allows this." })
  async decide(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<RecommendationView>> {
    const parsed = decisionSchema.safeParse(body);
    if (!parsed.success) throw AppError.validation("Invalid decision payload", issues(parsed.error));

    // `@AllowPrincipals("user")` already refused a machine credential, so a
    // missing user id here would mean the guard let something through.
    if (!tenant.userId) throw AppError.unauthenticated("A decision must be taken by a person.");

    return success(
      toView(
        await this.recommendations.decide({
          organizationId: tenant.organizationId,
          recommendationId: identifier(id),
          action: parsed.data.action,
          note: parsed.data.note ?? null,
          actorUserId: tenant.userId,
          origin: {
            ip: request.ip ?? null,
            userAgent:
              typeof request.headers["user-agent"] === "string"
                ? request.headers["user-agent"]
                : null,
            requestId:
              typeof request.headers["x-request-id"] === "string"
                ? request.headers["x-request-id"]
                : null,
          },
        }),
      ),
      meta(request),
    );
  }
}

/**
 * The console's vocabulary for a recommendation.
 *
 * Two fields are renamed on the way out and nothing else changes.
 * `processConfigId` is the accurate name inside the domain — `processId` already
 * means the derived id events carry, and overloading it there would be a trap —
 * but the console only ever knows one kind of process, so it says `processId`.
 * `implementationSteps` reads better on a screen than `steps`.
 *
 * Mapping here rather than in each component keeps the translation in one
 * place; spreading it through the UI is how a rename turns into a week.
 */
interface RecommendationView
  extends Omit<RecommendationRecord, "organizationId" | "processConfigId" | "steps"> {
  processId: string | null;
  implementationSteps: RecommendationRecord["steps"];
}

function toView(record: RecommendationRecord): RecommendationView {
  const { organizationId: _organizationId, processConfigId, steps, ...rest } = record;
  return { ...rest, processId: processConfigId, implementationSteps: steps };
}

function identifier(raw: string): string {
  const parsed = idSchema.safeParse(raw);
  if (!parsed.success) throw AppError.validation("Invalid recommendation id", issues(parsed.error));
  return parsed.data;
}

function issues(error: z.ZodError): string {
  return error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ");
}

function meta(request: AuthenticatedRequest) {
  return {
    requestId: (request.headers["x-request-id"] as string | undefined) ?? "unknown",
    generatedAt: Date.now(),
  };
}
