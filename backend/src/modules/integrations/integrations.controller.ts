import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Redirect,
  Req,
  UseGuards,
} from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { z } from "zod";

import {
  IntegrationsService,
  type CatalogueView,
  type ConnectivityReport,
  type CreatedIntegration,
  type IntegrationView,
} from "./integrations.service";
import {
  IntegrationsOAuthService,
  type AuthorizationStart,
} from "./integrations-oauth.service";
import { ConnectorLifecycleService } from "./connector-lifecycle.service";
import type { ConnectorResource } from "./connectors/connector";
import { postgresTableMappingSchema } from "../../domain/events/adapters/postgres.mapping";
import { AppConfigService } from "../../config/config.service";
import { AllowPrincipals, Public, RequirePermissions, RequireScopes } from "../auth/decorators";
import { Tenant, type AuthenticatedRequest, type TenantContext } from "../auth/tenant-context";
import { AppError } from "../../common/errors/app-error";
import { PublicRateLimitGuard } from "../../common/guards/public-rate-limit.guard";
import { success, type SuccessEnvelope } from "../../common/http/envelope";

/**
 * Integrations.
 *
 * No response from this controller contains credential material — not the API
 * key, not its digest, not the webhook signing secret. The integration row
 * references a credential by id and the id is not returned either, because it
 * has no use to a client and is one less thing to correlate.
 *
 * `POST /integrations` is the single, deliberate exception: connecting a source
 * mints the secret the provider will sign with, and a secret nobody is ever
 * shown is a credential nobody can use. It is returned in that one reply and no
 * read path can recover it afterwards, so the exposure is one response rather
 * than every future load of a settings screen. Any new route here inherits the
 * rule above, not the exception.
 *
 * Reads need `integrations.manage` too, rather than a softer view permission:
 * the list discloses which systems an organization has connected, which is
 * infrastructure information rather than operational data.
 */

const csv = <T extends string>(values: readonly T[]) =>
  z
    .string()
    .optional()
    .transform((raw) => (raw ? raw.split(",").map((part) => part.trim()).filter(Boolean) : undefined))
    .pipe(z.array(z.enum(values as [T, ...T[]])).optional());

const listQuerySchema = z.object({
  states: csv(["connected", "degraded", "error", "disconnected"] as const),
  categories: csv([
    "development",
    "communication",
    "payments",
    "databases",
    "cloud",
    "productivity",
  ] as const),
});

const idSchema = z.string().trim().min(1).max(128).regex(/^[A-Za-z0-9_:.-]+$/);

/**
 * `vendor` is the only required field, and it is checked against the catalogue
 * in the service rather than enumerated here: the catalogue is one list, and a
 * second copy in a validator is one that drifts.
 */
const createBodySchema = z.object({
  vendor: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(120).optional(),
  externalId: z.string().trim().min(1).max(128).optional(),
  connection: z
    .object({
      host: z.string().trim().min(1).max(253),
      port: z.number().int().min(1).max(65_535).optional(),
      database: z.string().trim().min(1).max(63),
      user: z.string().trim().min(1).max(63),
      password: z.string().min(1).max(256),
      ssl: z.enum(["require", "disable"]).optional(),
    })
    .optional(),
});

const connectionBodySchema = z.object({
  vendor: z.string().trim().min(1).max(64).optional(),
  connection: z.object({
    host: z.string().trim().min(1).max(253),
    port: z.number().int().min(1).max(65_535).optional(),
    database: z.string().trim().min(1).max(63),
    user: z.string().trim().min(1).max(63),
    password: z.string().min(1).max(256),
    ssl: z.enum(["require", "disable"]).optional(),
  }),
});

const probeBodySchema = z.object({
  vendor: z.string().trim().min(1).max(64),
  connection: connectionBodySchema.shape.connection,
});

const mappedResourcesBodySchema = z.object({
  resources: z
    .array(
      z.object({
        resource: z.string().trim().min(1).max(256),
        mapping: postgresTableMappingSchema,
      }),
    )
    .min(1)
    .max(50),
});

/**
 * What an operator may edit: the display name and the non-secret provider
 * settings. `state` is absent on purpose — the lifecycle has its own routes,
 * and a second way to reach it is a second set of timestamps to disagree with.
 *
 * Settings are flat scalars rather than arbitrary JSON. This column is provider
 * configuration, not a document store, and bounding depth, key count and value
 * length here is what keeps an operator-supplied body from becoming an
 * unbounded write.
 */
const updateBodySchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    settings: z
      .record(
        z.string().trim().min(1).max(64),
        z.union([z.string().max(500), z.number(), z.boolean(), z.null()]),
      )
      .refine((settings) => Object.keys(settings).length <= 50, "At most 50 settings")
      .optional(),
  })
  .refine(
    (body) => body.name !== undefined || body.settings !== undefined,
    "Nothing to update: send a name, settings, or both.",
  );

const vendorSchema = z.string().trim().min(1).max(64).regex(/^[a-z0-9-]+$/);

const callbackQuerySchema = z.object({
  code: z.string().min(1).max(2_048).optional(),
  state: z.string().min(1).max(8_192).optional(),
  /** Providers report a refusal here rather than by failing the request. */
  error: z.string().max(200).optional(),
});

/** `owner/repo` for GitHub. Kept generic — the connector knows what it means. */
const resourceBodySchema = z.object({
  resource: z.string().trim().min(1).max(256),
});

@ApiTags("integrations")
@Controller("integrations")
export class IntegrationsController {
  constructor(
    private readonly integrations: IntegrationsService,
    private readonly oauth: IntegrationsOAuthService,
    private readonly lifecycle: ConnectorLifecycleService,
    private readonly config: AppConfigService,
  ) {}

  @Get()
  @RequireScopes("integrations:read")
  @RequirePermissions("integrations.manage")
  @ApiOperation({
    summary: "Connected sources, with their observed delivery health",
    description:
      "`health` is computed from observed deliveries, not from the stored " +
      "state: an integration marked connected that has delivered nothing for a " +
      "day is reported degraded. Figures are null when nothing has ever been " +
      "delivered, never zero.",
  })
  @ApiResponse({ status: 200, description: "Integrations." })
  async list(
    @Tenant() tenant: TenantContext,
    @Query() query: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<IntegrationView[]>> {
    const parsed = listQuerySchema.safeParse(query);
    if (!parsed.success) throw AppError.validation("Invalid integration query", issues(parsed.error));

    return success(await this.integrations.list(tenant.organizationId, parsed.data), meta(request));
  }

  // Declared before `@Get(":id")` on purpose: Nest matches in declaration order,
  // and the other way round `catalogue` is read as an integration id.
  @Get("catalogue")
  @RequireScopes("integrations:read")
  @RequirePermissions("integrations.manage")
  @ApiOperation({
    summary: "Connectors the platform can receive, and which are already present",
    description:
      "The list is a property of the code that normalizes each provider's " +
      "payload, so it is the same for every organization. Only `connected` " +
      "differs, and it means a row exists in any state — a disconnected " +
      "integration is reconnected rather than added again.",
  })
  @ApiResponse({ status: 200, description: "The catalogue." })
  async catalogue(
    @Tenant() tenant: TenantContext,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<CatalogueView[]>> {
    return success(await this.integrations.catalogue(tenant.organizationId), meta(request));
  }

  @Post("connection/probe")
  @HttpCode(200)
  @AllowPrincipals("user")
  @RequireScopes("integrations:write")
  @RequirePermissions("integrations.manage")
  @ApiOperation({
    summary: "Test a database connection without storing it",
    description:
      "Refuses to persist a password that cannot actually reach the database. " +
      "Nothing is written on success or failure.",
  })
  async probeConnection(
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<{ ok: boolean; accountLabel: string | null; detail: string }>> {
    const parsed = probeBodySchema.safeParse(body);
    if (!parsed.success) throw AppError.validation("Invalid connection", issues(parsed.error));

    return success(
      await this.integrations.probeConnection(parsed.data.vendor, parsed.data.connection),
      meta(request),
    );
  }

  @Get(":id")
  @RequireScopes("integrations:read")
  @RequirePermissions("integrations.manage")
  @ApiOperation({ summary: "One integration" })
  @ApiResponse({ status: 200, description: "The integration." })
  @ApiResponse({ status: 404, description: "No such integration in this organization." })
  async find(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<IntegrationView>> {
    return success(
      await this.integrations.find(tenant.organizationId, identifier(id)),
      meta(request),
    );
  }

  @Post()
  @HttpCode(201)
  @AllowPrincipals("user")
  @RequireScopes("integrations:write")
  @RequirePermissions("integrations.manage")
  @ApiOperation({
    summary: "Connect a source from the catalogue",
    description:
      "Mints the credential inbound deliveries will authenticate with and " +
      "returns the webhook endpoint and signing secret. This is the only " +
      "response in the API that carries credential material, and the secret " +
      "cannot be read back afterwards — losing it means rotating the credential.",
  })
  @ApiResponse({ status: 201, description: "Connected. Carries the signing secret, once." })
  @ApiResponse({ status: 400, description: "No such connector in the catalogue." })
  @ApiResponse({ status: 409, description: "That vendor is already connected." })
  async create(
    @Tenant() tenant: TenantContext,
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<CreatedIntegration>> {
    const parsed = createBodySchema.safeParse(body);
    if (!parsed.success) {
      throw AppError.validation("Invalid integration", issues(parsed.error));
    }

    return success(
      await this.integrations.create(
        tenant.organizationId,
        parsed.data,
        origin(request),
        requireUser(tenant),
      ),
      meta(request),
    );
  }

  @Post("oauth/:vendor/authorize")
  @HttpCode(200)
  @AllowPrincipals("user")
  @RequireScopes("integrations:write")
  @RequirePermissions("integrations.manage")
  @ApiOperation({
    summary: "Begin connecting a source by authorizing it at the provider",
    description:
      "Returns where to send the browser. Authenticated on purpose: the callback " +
      "that follows carries no credential of its own — a browser returning from " +
      "the provider has no Authorization header — so who is connecting, and for " +
      "which organization, is sealed into the encrypted `state` here and read " +
      "back there. Nothing is created by this call.",
  })
  @ApiResponse({ status: 200, description: "Where to send the browser, and what it grants." })
  @ApiResponse({ status: 404, description: "That vendor does not connect this way." })
  @ApiResponse({ status: 503, description: "The connector is not configured on this deployment." })
  async authorize(
    @Tenant() tenant: TenantContext,
    @Param("vendor") vendor: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<AuthorizationStart>> {
    const parsed = vendorSchema.safeParse(vendor);
    if (!parsed.success) throw AppError.notFound("connector");

    return success(
      await this.oauth.begin(tenant.organizationId, parsed.data, requireUser(tenant)),
      meta(request),
    );
  }

  /**
   * The provider sends the browser here.
   *
   * `@Public()` because it exists to establish a credential and therefore cannot
   * require one, and a redirect rather than JSON because a person is looking at
   * it. Everything it trusts comes out of the encrypted `state`.
   */
  @Get("oauth/:vendor/callback")
  @Public()
  @UseGuards(PublicRateLimitGuard)
  @Redirect()
  @ApiOperation({ summary: "Complete an authorization and return to the console" })
  @ApiResponse({ status: 302, description: "Redirect back to the console." })
  async callback(
    @Param("vendor") vendor: string,
    @Query() query: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<{ url: string; statusCode: number }> {
    const name = vendorSchema.safeParse(vendor);
    if (!name.success) return this.backToConsole({ connect_error: "unknown_connector" });

    const parsed = callbackQuerySchema.safeParse(query);
    if (!parsed.success) return this.backToConsole({ connect_error: "invalid_request" });

    // The operator declined at the provider, or the provider refused. Not a
    // fault on our side, so it lands on the integrations page rather than a 500.
    if (parsed.data.error) return this.backToConsole({ connect_error: "provider_declined" });
    if (!parsed.data.code || !parsed.data.state) {
      return this.backToConsole({ connect_error: "invalid_request" });
    }

    // Every exit from here is a redirect, including the faults. This is the one
    // route a person lands on directly — an expired state or an unconfigured
    // connector rendering a JSON error body would strand them on the API host
    // with no way back, so the reason travels home as a parameter instead.
    try {
      const outcome = await this.oauth.complete(
        name.data,
        parsed.data.code,
        parsed.data.state,
        origin(request),
      );

      return outcome.kind === "authorized"
        ? this.backToConsole({ connect: outcome.integrationId })
        : this.backToConsole({ connect_error: outcome.reason });
    } catch (error) {
      const code = error instanceof AppError ? error.code : "unknown";
      return this.backToConsole({
        connect_error: code === "dependency_unavailable" ? "not_configured" : "invalid_request",
      });
    }
  }

  @Get(":id/resources")
  @AllowPrincipals("user")
  @RequireScopes("integrations:read")
  @RequirePermissions("integrations.manage")
  @ApiOperation({
    summary: "What this integration's authorization can be pointed at",
    description:
      "Only resources the granted token can actually subscribe to are listed. " +
      "Offering one it cannot would fail after the operator has already chosen, " +
      "which is the worst moment to discover a permission problem.",
  })
  @ApiResponse({ status: 200, description: "Selectable resources." })
  @ApiResponse({ status: 400, description: "This integration was not authorized through a provider." })
  async resources(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<ConnectorResource[]>> {
    return success(
      await this.oauth.listResources(tenant.organizationId, identifier(id)),
      meta(request),
    );
  }

  @Post(":id/resource")
  @HttpCode(200)
  @AllowPrincipals("user")
  @RequireScopes("integrations:write")
  @RequirePermissions("integrations.manage")
  @ApiOperation({
    summary: "Point the integration at a resource and register its webhook",
    description:
      "This is the step that makes events flow: it registers a webhook at the " +
      "provider with a freshly minted signing secret, and only then moves the " +
      "integration to connected. A failure at the provider therefore leaves it " +
      "reading as not connected, which is the truth.",
  })
  @ApiResponse({ status: 200, description: "Connected, and subscribed at the provider." })
  @ApiResponse({ status: 400, description: "The provider refused, or this integration is not authorized." })
  async selectResource(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<IntegrationView>> {
    const parsed = resourceBodySchema.safeParse(body);
    if (!parsed.success) throw AppError.validation("Invalid resource", issues(parsed.error));

    await this.oauth.selectResource(
      tenant.organizationId,
      identifier(id),
      parsed.data.resource,
      origin(request),
      requireUser(tenant),
    );

    return success(
      await this.integrations.find(tenant.organizationId, identifier(id)),
      meta(request),
    );
  }

  @Post(":id/connection")
  @HttpCode(200)
  @AllowPrincipals("user")
  @RequireScopes("integrations:write")
  @RequirePermissions("integrations.manage")
  @ApiOperation({
    summary: "Replace the encrypted database connection",
    description: "Probes first. The previous secret is overwritten and never returned.",
  })
  async updateConnection(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<IntegrationView>> {
    const parsed = connectionBodySchema.safeParse(body);
    if (!parsed.success) throw AppError.validation("Invalid connection", issues(parsed.error));

    return success(
      await this.integrations.updateConnection(
        tenant.organizationId,
        identifier(id),
        parsed.data.connection,
        origin(request),
        requireUser(tenant),
      ),
      meta(request),
    );
  }

  @Post(":id/resources")
  @HttpCode(200)
  @AllowPrincipals("user")
  @RequireScopes("integrations:write")
  @RequirePermissions("integrations.manage")
  @ApiOperation({
    summary: "Map tables and columns this integration should poll",
  })
  async mapResources(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<IntegrationView>> {
    const parsed = mappedResourcesBodySchema.safeParse(body);
    if (!parsed.success) throw AppError.validation("Invalid table mapping", issues(parsed.error));

    return success(
      await this.integrations.mapResources(
        tenant.organizationId,
        identifier(id),
        parsed.data.resources,
        origin(request),
        requireUser(tenant),
      ),
      meta(request),
    );
  }

  @Patch(":id")
  @HttpCode(200)
  @AllowPrincipals("user")
  @RequireScopes("integrations:write")
  @RequirePermissions("integrations.manage")
  @ApiOperation({
    summary: "Edit the display name and provider settings",
    description:
      "Settings are replaced wholesale rather than merged — the caller sends " +
      "the complete map, because merging would leave no way to remove a key. " +
      "This route cannot change lifecycle state or touch credentials: state has " +
      "its own transitions, and a signing secret is rotated, never edited.",
  })
  @ApiResponse({ status: 200, description: "The integration, as it now stands." })
  @ApiResponse({ status: 400, description: "Nothing to update, or a setting that is not a scalar." })
  @ApiResponse({ status: 404, description: "No such integration in this organization." })
  async update(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<IntegrationView>> {
    const parsed = updateBodySchema.safeParse(body);
    if (!parsed.success) {
      throw AppError.validation("Invalid integration update", issues(parsed.error));
    }

    return success(
      await this.integrations.update(
        tenant.organizationId,
        identifier(id),
        parsed.data,
        origin(request),
        requireUser(tenant),
      ),
      meta(request),
    );
  }

  @Post(":id/test")
  @HttpCode(200)
  @RequireScopes("integrations:read")
  @RequirePermissions("integrations.manage")
  @ApiOperation({
    summary: "Report what the platform knows about connectivity",
    description:
      "Observed deliveries always contribute findings. When the connector " +
      "implements a provider probe, that call runs as well — a real request, " +
      "never a fabricated success.",
  })
  @ApiResponse({ status: 200, description: "Connectivity findings." })
  async test(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<ConnectivityReport>> {
    return success(
      await this.integrations.test(tenant.organizationId, identifier(id)),
      meta(request),
    );
  }

  @Post(":id/sync")
  @HttpCode(202)
  @AllowPrincipals("user")
  @RequireScopes("integrations:write")
  @RequirePermissions("integrations.manage")
  @ApiOperation({
    summary: "Enqueue an initial or incremental pull",
    description:
      "Returns 202 with a sync id. The worker runs the job. Connectors that " +
      "only receive webhooks refuse this rather than reporting a fake success.",
  })
  @ApiResponse({ status: 202, description: "Queued." })
  @ApiResponse({ status: 400, description: "This connector does not pull." })
  async sync(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<{ id: string; kind: string; status: string }>> {
    return success(
      await this.lifecycle.enqueueSync(
        tenant.organizationId,
        identifier(id),
        "initial",
        origin(request),
        requireUser(tenant),
      ),
      meta(request),
    );
  }

  @Get(":id/syncs")
  @RequireScopes("integrations:read")
  @RequirePermissions("integrations.manage")
  @ApiOperation({ summary: "Recent pull jobs for this integration" })
  async listSyncs(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Req() request: AuthenticatedRequest,
  ) {
    return success(
      await this.lifecycle.listSyncs(tenant.organizationId, identifier(id)),
      meta(request),
    );
  }

  @Post(":id/connect")
  @HttpCode(200)
  @AllowPrincipals("user")
  @RequireScopes("integrations:write")
  @RequirePermissions("integrations.manage")
  @ApiOperation({
    summary: "Connect, or reconnect",
    description:
      "One operation rather than two: reconnecting is connecting something that " +
      "was disconnected, and two code paths for one transition drift apart.",
  })
  @ApiResponse({ status: 200, description: "The integration, now connected." })
  async connect(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<IntegrationView>> {
    // Re-register at the provider first. If it refuses, the integration stays
    // disconnected rather than claiming a subscription it does not have.
    await this.oauth.resubscribeIfAuthorized(tenant.organizationId, identifier(id), {
      actorUserId: requireUser(tenant),
      origin: origin(request),
    });

    return success(
      await this.integrations.setState(
        tenant.organizationId,
        identifier(id),
        "connected",
        origin(request),
        requireUser(tenant),
      ),
      meta(request),
    );
  }

  @Post(":id/disconnect")
  @HttpCode(200)
  @AllowPrincipals("user")
  @RequireScopes("integrations:write")
  @RequirePermissions("integrations.manage")
  @ApiOperation({
    summary: "Stop accepting deliveries, without deleting anything",
    description: "The credential is left in place so the integration can be reconnected.",
  })
  @ApiResponse({ status: 200, description: "The integration, now disconnected." })
  async disconnect(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<IntegrationView>> {
    // Remove the subscription at the provider, for integrations that have one.
    // Ingestion authenticates against the API key and never reads this row, so
    // flipping the column alone would stop nothing — the provider would keep
    // delivering and InsideMap would keep accepting.
    await this.oauth.unsubscribeIfAuthorized(tenant.organizationId, identifier(id));

    return success(
      await this.integrations.setState(
        tenant.organizationId,
        identifier(id),
        "disconnected",
        origin(request),
        requireUser(tenant),
      ),
      meta(request),
    );
  }

  @Delete(":id")
  @HttpCode(204)
  @AllowPrincipals("user")
  @RequireScopes("integrations:write")
  @RequirePermissions("integrations.manage")
  @ApiOperation({
    summary: "Delete an integration",
    description:
      "The credential it referenced is revoked rather than deleted — audit rows " +
      "name it, and deleting it would leave them pointing at nothing. Revocation " +
      "stops it authenticating immediately, which is the part that matters.",
  })
  @ApiResponse({ status: 204, description: "Deleted." })
  @ApiResponse({ status: 404, description: "No such integration in this organization." })
  async remove(
    @Tenant() tenant: TenantContext,
    @Param("id") id: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<void> {
    // Before the row goes: once it is deleted there is no stored subscription id
    // left to remove one with, and the webhook would outlive everything that
    // knows about it. Revoking the key does stop ingestion either way.
    await this.oauth.unsubscribeIfAuthorized(tenant.organizationId, identifier(id));

    await this.integrations.remove(
      tenant.organizationId,
      identifier(id),
      origin(request),
      requireUser(tenant),
    );
  }

  /**
   * Back to the console's integrations page, carrying one query parameter that
   * says what happened. Never a token — the sign-in flow uses a fragment for
   * that reason, and this one has nothing secret to hand over.
   */
  private backToConsole(params: Record<string, string>): { url: string; statusCode: number } {
    const query = new URLSearchParams(params);
    return {
      url: `${this.config.get("CONSOLE_URL")}/integrations?${query.toString()}`,
      statusCode: 302,
    };
  }
}

function requireUser(tenant: TenantContext): string {
  // `@AllowPrincipals("user")` already refused a machine credential, so this is
  // a guard against the guard being removed rather than an expected path.
  if (!tenant.userId) throw AppError.unauthenticated("This action must be taken by a person.");
  return tenant.userId;
}

function identifier(raw: string): string {
  const parsed = idSchema.safeParse(raw);
  if (!parsed.success) throw AppError.validation("Invalid integration id", issues(parsed.error));
  return parsed.data;
}

function origin(request: AuthenticatedRequest) {
  return {
    ip: request.ip ?? null,
    userAgent:
      typeof request.headers["user-agent"] === "string" ? request.headers["user-agent"] : null,
    requestId:
      typeof request.headers["x-request-id"] === "string" ? request.headers["x-request-id"] : null,
  };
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
