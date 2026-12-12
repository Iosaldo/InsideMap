import { Body, Controller, Get, Headers, HttpCode, Param, Post, Req, UseGuards } from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import { z } from "zod";

import { BillingService, type BillingActor, type BillingOverview, type PublicPlanView } from "./billing.service";
import { AllowPrincipals, Public, RequirePermissions, RequireScopes } from "../auth/decorators";
import { Tenant, type AuthenticatedRequest, type TenantContext } from "../auth/tenant-context";
import { AppError } from "../../common/errors/app-error";
import { PublicRateLimitGuard } from "../../common/guards/public-rate-limit.guard";
import { success, type SuccessEnvelope } from "../../common/http/envelope";
import { AppConfigService } from "../../config/config.service";
import { PAID_PLANS, PLANS } from "../../domain/accounts/account";

const checkoutSchema = z.object({
  plan: z.enum(PAID_PLANS),
  interval: z.enum(["month", "year"]).default("month"),
  successUrl: z.string().url().max(2_048).optional(),
  cancelUrl: z.string().url().max(2_048).optional(),
});

const portalSchema = z.object({
  returnUrl: z.string().url().max(2_048).optional(),
});

const cancelSchema = z.object({
  atPeriodEnd: z.boolean().default(true),
});

const planIdSchema = z.enum(PLANS);

@ApiTags("plans")
@Controller("plans")
export class PlansController {
  constructor(private readonly billing: BillingService) {}

  @Get()
  @Public()
  @ApiOperation({ summary: "Public commercial catalogue" })
  catalogue(@Req() request: AuthenticatedRequest): SuccessEnvelope<PublicPlanView[]> {
    return success(this.billing.catalogue(), meta(request));
  }

  @Get(":id")
  @Public()
  @ApiOperation({ summary: "One commercial plan" })
  one(
    @Param("id") id: string,
    @Req() request: AuthenticatedRequest,
  ): SuccessEnvelope<PublicPlanView> {
    const parsed = planIdSchema.safeParse(id);
    if (!parsed.success) throw AppError.notFound("plan");
    return success(this.billing.plan(parsed.data), meta(request));
  }
}

@ApiTags("billing")
@Controller("billing")
export class BillingController {
  constructor(
    private readonly billing: BillingService,
    private readonly config: AppConfigService,
  ) {}

  @Get()
  @AllowPrincipals("user")
  @RequireScopes("billing:write")
  @RequirePermissions("billing.manage")
  @ApiOperation({ summary: "Current subscription, usage and invoices" })
  async overview(
    @Tenant() tenant: TenantContext,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<BillingOverview>> {
    return success(await this.billing.overview(tenant.organizationId), meta(request));
  }

  @Get("subscription")
  @AllowPrincipals("user")
  @RequireScopes("billing:write")
  @RequirePermissions("billing.manage")
  async subscription(
    @Tenant() tenant: TenantContext,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<BillingOverview["subscription"]>> {
    const overview = await this.billing.overview(tenant.organizationId);
    return success(overview.subscription, meta(request));
  }

  @Get("usage")
  @AllowPrincipals("user")
  @RequireScopes("billing:write")
  @RequirePermissions("billing.manage")
  async usage(
    @Tenant() tenant: TenantContext,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<BillingOverview["usage"]>> {
    const overview = await this.billing.overview(tenant.organizationId);
    return success(overview.usage, meta(request));
  }

  @Get("entitlements")
  @AllowPrincipals("user")
  @RequireScopes("billing:write")
  @RequirePermissions("billing.manage")
  async entitlements(
    @Tenant() tenant: TenantContext,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<BillingOverview["entitlements"]>> {
    const overview = await this.billing.overview(tenant.organizationId);
    return success(overview.entitlements, meta(request));
  }

  @Post("checkout")
  @HttpCode(200)
  @AllowPrincipals("user")
  @RequireScopes("billing:write")
  @RequirePermissions("billing.manage")
  async checkout(
    @Tenant() tenant: TenantContext,
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<{ url: string }>> {
    const parsed = checkoutSchema.safeParse(body);
    if (!parsed.success) throw AppError.validation("Invalid checkout request", issues(parsed.error));
    const consoleUrl = this.config.get("CONSOLE_URL");
    return success(
      await this.billing.checkout(actor(tenant, request), {
        plan: parsed.data.plan,
        interval: parsed.data.interval,
        successUrl: parsed.data.successUrl ?? `${consoleUrl}/settings/billing?checkout=success`,
        cancelUrl: parsed.data.cancelUrl ?? `${consoleUrl}/settings/billing?checkout=canceled`,
      }),
      meta(request),
    );
  }

  @Post("portal")
  @HttpCode(200)
  @AllowPrincipals("user")
  @RequireScopes("billing:write")
  @RequirePermissions("billing.manage")
  async portal(
    @Tenant() tenant: TenantContext,
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<{ url: string }>> {
    const parsed = portalSchema.safeParse(body ?? {});
    if (!parsed.success) throw AppError.validation("Invalid portal request", issues(parsed.error));
    const consoleUrl = this.config.get("CONSOLE_URL");
    return success(
      await this.billing.portal(
        actor(tenant, request),
        parsed.data.returnUrl ?? `${consoleUrl}/settings/billing`,
      ),
      meta(request),
    );
  }

  @Post("cancel")
  @HttpCode(200)
  @AllowPrincipals("user")
  @RequireScopes("billing:write")
  @RequirePermissions("billing.manage")
  async cancel(
    @Tenant() tenant: TenantContext,
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<BillingOverview>> {
    const parsed = cancelSchema.safeParse(body ?? {});
    if (!parsed.success) throw AppError.validation("Invalid cancel request", issues(parsed.error));
    return success(
      await this.billing.cancel(actor(tenant, request), parsed.data.atPeriodEnd),
      meta(request),
    );
  }

  @Post("reactivate")
  @HttpCode(200)
  @AllowPrincipals("user")
  @RequireScopes("billing:write")
  @RequirePermissions("billing.manage")
  async reactivate(
    @Tenant() tenant: TenantContext,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<BillingOverview>> {
    return success(await this.billing.reactivate(actor(tenant, request)), meta(request));
  }
}

@ApiTags("billing")
@Controller("billing/webhooks")
export class BillingWebhookController {
  constructor(private readonly billing: BillingService) {}

  @Post("stripe")
  @Public()
  @UseGuards(PublicRateLimitGuard)
  @HttpCode(200)
  @ApiOperation({
    summary: "Stripe billing webhooks",
    description:
      "The Stripe Dashboard endpoint must be created with API version 2024-06-20 (same as the provider). Events: checkout.session.*, customer.subscription.*, invoice.paid, invoice.payment_failed, invoice.payment_action_required.",
  })
  async stripe(
    @Req() request: AuthenticatedRequest,
    @Headers("stripe-signature") signature: string | undefined,
  ): Promise<{ received: true }> {
    const raw = request.rawBody;
    if (!raw || raw.length === 0) {
      throw AppError.invalidPayload("Empty billing webhook body.");
    }
    return this.billing.handleWebhook(raw, signature);
  }
}

function actor(tenant: TenantContext, request: AuthenticatedRequest): BillingActor {
  return {
    organizationId: tenant.organizationId,
    userId: tenant.userId ?? null,
    ip: request.ip ?? null,
    userAgent: typeof request.headers["user-agent"] === "string" ? request.headers["user-agent"] : null,
    requestId: (request.headers["x-request-id"] as string | undefined) ?? null,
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
