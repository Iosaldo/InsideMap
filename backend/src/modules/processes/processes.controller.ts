import { Controller, Get, Param, Query, Req } from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { z } from "zod";

import {
  ProcessesService,
  type ProcessDetail,
  type ProcessGraphView,
  type ProcessOption,
  type ProcessSummary,
} from "./processes.service";
import { RequirePermissions, RequireScopes } from "../auth/decorators";
import { Tenant, type AuthenticatedRequest, type TenantContext } from "../auth/tenant-context";
import { AppError } from "../../common/errors/app-error";
import { success, type SuccessEnvelope } from "../../common/http/envelope";

/**
 * Processes, as the console reads them.
 *
 * Filtering and sorting are applied here rather than in the service because
 * they are presentation concerns over an already-computed list — the service
 * answers "what is true of these processes", and this decides which of them the
 * caller asked to see.
 *
 * Every route resolves its target through the service, which scopes the lookup
 * to the caller's organization. No handler takes an organization id from the
 * request; it comes from the authenticated session and nowhere else.
 */

const csv = (raw: string | undefined): string[] | undefined =>
  raw ? raw.split(",").map((part) => part.trim()).filter(Boolean) : undefined;

const listQuerySchema = z.object({
  search: z.string().trim().max(200).optional(),
  statuses: z
    .string()
    .optional()
    .transform(csv)
    .pipe(z.array(z.enum(["normal", "warning", "critical", "unknown"])).optional()),
  domains: z.string().optional().transform(csv),
  sortKey: z
    .enum(["name", "healthScore", "errorRatePct", "throughputPerMin", "volume24h", "activeSignals"])
    .default("name"),
  sortDirection: z.enum(["asc", "desc"]).default("asc"),
});

const identifierSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  // Ids, slugs and scope keys only. Rejecting anything else here keeps a
  // path segment from reaching a repository as a wildcard.
  .regex(/^[A-Za-z0-9_:.-]+$/, "must be a process id, slug or scope key");

@ApiTags("processes")
@Controller("processes")
export class ProcessesController {
  constructor(private readonly processes: ProcessesService) {}

  @Get()
  @RequireScopes("processes:read")
  @RequirePermissions("processes.view")
  @ApiOperation({
    summary: "Processes with their observed health",
    description:
      "Declared configuration joined with measurements derived from events at " +
      "read time. A process the platform cannot currently see comes back with " +
      "`status: \"unknown\"`, a reason, and null measurements — never zeroes.",
  })
  @ApiResponse({ status: 200, description: "Processes matching the filters." })
  async list(
    @Tenant() tenant: TenantContext,
    @Query() query: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<ProcessSummary[]>> {
    const parsed = listQuerySchema.safeParse(query);
    if (!parsed.success) throw AppError.validation("Invalid process query", issues(parsed.error));

    const all = await this.processes.list(tenant.organizationId);
    return success(applyQuery(all, parsed.data), meta(request));
  }

  /**
   * Declared before `:id` on purpose.
   *
   * Nest matches routes in declaration order, so `/processes/domains` would
   * otherwise be handled by the detail route with an id of "domains" and return
   * a 404 for a route that exists.
   */
  @Get("domains")
  @RequireScopes("processes:read")
  @RequirePermissions("processes.view")
  @ApiOperation({ summary: "Distinct process domains, for filter lists" })
  @ApiResponse({ status: 200, description: "Sorted distinct domains." })
  async domains(
    @Tenant() tenant: TenantContext,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<string[]>> {
    return success(await this.processes.domains(tenant.organizationId), meta(request));
  }

  @Get("options")
  @RequireScopes("processes:read")
  @RequirePermissions("processes.view")
  @ApiOperation({
    summary: "Lightweight process list for pickers",
    description: "Id, name and status only — avoids shipping full summaries to a dropdown.",
  })
  @ApiResponse({ status: 200, description: "Process options." })
  async options(
    @Tenant() tenant: TenantContext,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<ProcessOption[]>> {
    return success(await this.processes.options(tenant.organizationId), meta(request));
  }

  @Get(":id")
  @RequireScopes("processes:read")
  @RequirePermissions("processes.view")
  @ApiOperation({
    summary: "One process, with its dependencies and series",
    description: "Accepts a process id, its slug, or its scope key.",
  })
  @ApiResponse({ status: 200, description: "The process." })
  @ApiResponse({ status: 404, description: "No such process in this organization." })
  async detail(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<ProcessDetail>> {
    return success(
      await this.processes.detail(tenant.organizationId, identifier(id)),
      meta(request),
    );
  }

  @Get(":id/graph")
  @RequireScopes("processes:read")
  @RequirePermissions("processes.view")
  @ApiOperation({
    summary: "The authored process map",
    description:
      "Topology and layout as drawn by the organization. Node positions are " +
      "stored rather than computed, so the map does not rearrange itself " +
      "between visits.",
  })
  @ApiResponse({ status: 200, description: "Nodes and edges." })
  @ApiResponse({ status: 404, description: "No such process in this organization." })
  async graph(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<ProcessGraphView>> {
    return success(await this.processes.graph(tenant.organizationId, identifier(id)), meta(request));
  }
}

function identifier(raw: string): string {
  const parsed = identifierSchema.safeParse(raw);
  if (!parsed.success) throw AppError.validation("Invalid process identifier", issues(parsed.error));
  return parsed.data;
}

/**
 * Search, filter and sort over the computed list.
 *
 * Sorting puts unknowns last regardless of direction. They have no value to
 * order by, and letting them sort as if they were zero would place every
 * unmonitored process at the top of an ascending health list — exactly where an
 * operator would read them as the worst performers rather than the unmeasured
 * ones.
 */
function applyQuery(
  processes: readonly ProcessSummary[],
  query: z.infer<typeof listQuerySchema>,
): ProcessSummary[] {
  let result = [...processes];

  if (query.search) {
    const needle = query.search.toLowerCase();
    result = result.filter(
      (process) =>
        process.name.toLowerCase().includes(needle) ||
        process.slug.toLowerCase().includes(needle) ||
        process.domain.toLowerCase().includes(needle),
    );
  }

  if (query.statuses?.length) {
    const wanted = new Set(query.statuses);
    result = result.filter((process) => wanted.has(process.status));
  }

  if (query.domains?.length) {
    const wanted = new Set(query.domains);
    result = result.filter((process) => wanted.has(process.domain));
  }

  const direction = query.sortDirection === "desc" ? -1 : 1;

  return result.sort((a, b) => {
    if (query.sortKey === "name") return a.name.localeCompare(b.name) * direction;

    const left = a[query.sortKey];
    const right = b[query.sortKey];

    if (left === null && right === null) return 0;
    if (left === null) return 1;
    if (right === null) return -1;

    return (left - right) * direction;
  });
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
