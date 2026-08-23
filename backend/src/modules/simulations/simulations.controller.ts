import { Body, Controller, Get, HttpCode, Param, Post, Query, Req } from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { z } from "zod";

import {
  SimulationsService,
  type ProjectionResult,
} from "./simulations.service";
import { AllowPrincipals, RequirePermissions, RequireScopes } from "../auth/decorators";
import { Tenant, type AuthenticatedRequest, type TenantContext } from "../auth/tenant-context";
import { AppError } from "../../common/errors/app-error";
import { success, type SuccessEnvelope } from "../../common/http/envelope";
import type { ScenarioLeverRecord, SimulationRecord } from "../../ports";

/**
 * Simulations.
 *
 * Every route here returns projections. The response shape makes that
 * unmissable: metrics carry `uncertainty`, results carry `assumptions`, and a
 * run that could not be made comes back as a `failed` simulation with a stated
 * reason rather than as an empty success.
 */

const scenarioSchema = z.object({
  processId: z.string().trim().min(1).max(128).regex(/^[A-Za-z0-9_:.-]+$/),
  name: z.string().trim().max(160).optional(),
  description: z.string().trim().max(2_000).optional(),
  // Bounded to the range the lever library exposes. A caller asking for 500×
  // traffic is not exploring a scenario, and the model has nothing useful to
  // say that far outside what was observed.
  trafficMultiplier: z.coerce.number().min(0.25).max(5).optional(),
  capacityMultiplier: z.coerce.number().min(0.5).max(4).optional(),
  latencyReductionMs: z.coerce.number().min(0).max(2_000).optional(),
});

const listQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

const idSchema = z.string().trim().min(1).max(128).regex(/^[A-Za-z0-9_:.-]+$/);

@ApiTags("simulations")
@Controller("simulations")
export class SimulationsController {
  constructor(private readonly simulations: SimulationsService) {}

  @Get()
  @RequireScopes("simulations:read")
  @RequirePermissions("simulations.run")
  @ApiOperation({ summary: "Past simulations, most recent first" })
  @ApiResponse({ status: 200, description: "Simulations." })
  async list(
    @Tenant() tenant: TenantContext,
    @Query() query: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<SimulationRecord[]>> {
    const parsed = listQuerySchema.safeParse(query);
    if (!parsed.success) throw AppError.validation("Invalid query", issues(parsed.error));

    return success(
      await this.simulations.list(tenant.organizationId, parsed.data.limit),
      meta(request),
    );
  }

  /**
   * Declared before `:id`, or Nest would route `/simulations/levers` into the
   * detail handler and answer 404 for a route that exists.
   */
  @Get("levers")
  @RequireScopes("simulations:read")
  @RequirePermissions("simulations.run")
  @ApiOperation({
    summary: "The levers the model can act on",
    description:
      "Only levers the projection model actually implements are listed. " +
      "Offering one the model ignores would let an operator move it, see no " +
      "change, and conclude the change is safe.",
  })
  @ApiResponse({ status: 200, description: "Available levers." })
  levers(
    @Req() request: AuthenticatedRequest,
  ): SuccessEnvelope<readonly ScenarioLeverRecord[]> {
    return success(this.simulations.levers(), meta(request));
  }

  @Post("preview")
  @HttpCode(200)
  @RequireScopes("simulations:read")
  @RequirePermissions("simulations.run")
  @ApiOperation({
    summary: "Project a scenario without storing it",
    description:
      "For the live scenario editor. Refuses with 422 when the process has no " +
      "observed baseline to project from — a curve drawn from defaults would be " +
      "indistinguishable from a real result.",
  })
  @ApiResponse({ status: 200, description: "The projection, with its band and assumptions." })
  @ApiResponse({ status: 422, description: "Not enough observed data to project from." })
  async preview(
    @Tenant() tenant: TenantContext,
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<ProjectionResult>> {
    const parsed = scenarioSchema.safeParse(body);
    if (!parsed.success) throw AppError.validation("Invalid scenario", issues(parsed.error));

    // A refusal surfaces as 422 from the service: the request is well-formed,
    // the observed data simply is not there yet.
    return success(
      await this.simulations.preview(tenant.organizationId, parsed.data),
      meta(request),
    );
  }

  @Post()
  @HttpCode(201)
  @AllowPrincipals("user")
  @RequireScopes("simulations:write")
  @RequirePermissions("simulations.run")
  @ApiOperation({
    summary: "Run a scenario and store the result",
    description:
      "A run that cannot be made is stored as a `failed` simulation carrying its " +
      "reason, not discarded — it is the answer to why a process has no " +
      "simulations, and dropping it would make the refusal look like a bug.",
  })
  @ApiResponse({ status: 201, description: "The stored simulation, complete or failed." })
  @ApiResponse({ status: 404, description: "No such process in this organization." })
  async run(
    @Tenant() tenant: TenantContext,
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<SimulationRecord>> {
    const parsed = scenarioSchema.safeParse(body);
    if (!parsed.success) throw AppError.validation("Invalid scenario", issues(parsed.error));
    if (!tenant.userId) throw AppError.unauthenticated("A simulation must be run by a person.");

    return success(
      await this.simulations.run(
        { organizationId: tenant.organizationId, actorUserId: tenant.userId },
        parsed.data,
      ),
      meta(request),
    );
  }

  @Get(":id")
  @RequireScopes("simulations:read")
  @RequirePermissions("simulations.run")
  @ApiOperation({ summary: "One simulation, with its assumptions and verdict" })
  @ApiResponse({ status: 200, description: "The simulation." })
  @ApiResponse({ status: 404, description: "No such simulation in this organization." })
  async find(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<SimulationRecord>> {
    const parsed = idSchema.safeParse(id);
    if (!parsed.success) throw AppError.validation("Invalid simulation id", issues(parsed.error));

    return success(
      await this.simulations.find(tenant.organizationId, parsed.data),
      meta(request),
    );
  }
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
