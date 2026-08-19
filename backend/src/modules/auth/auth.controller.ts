import { Body, Controller, Get, HttpCode, Post, Req } from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { z } from "zod";

import { AuthService, type RequestOrigin } from "./auth.service";
import { AllowPrincipals, Public } from "./decorators";
import { MIN_PASSWORD_LENGTH } from "./password.service";
import { Tenant, type AuthenticatedRequest, type TenantContext } from "./tenant-context";
import { AppError } from "../../common/errors/app-error";
import { success, type SuccessEnvelope } from "../../common/http/envelope";

/**
 * Session endpoints.
 *
 * `login` and `refresh` are the only routes in the application that are
 * genuinely unauthenticated — they exist to produce a credential, so they
 * cannot require one. Everything else here needs a live session.
 */

const loginSchema = z.object({
  email: z.string().trim().email().max(320),
  // Only a bound is enforced on the way in. The minimum length belongs to
  // registration; rejecting a short password at login would tell the caller
  // something about the stored one.
  password: z.string().min(1).max(512),
  /** Required only for a person who belongs to more than one organization. */
  organizationId: z.string().trim().min(1).max(64).optional(),
});

const refreshSchema = z.object({
  refreshToken: z.string().min(1).max(512),
});

@ApiTags("auth")
@Controller("auth")
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post("login")
  @Public()
  @HttpCode(200)
  @ApiOperation({
    summary: "Exchange email and password for a session",
    description:
      `Returns a short-lived access token and a rotating refresh token. Passwords ` +
      `must be at least ${MIN_PASSWORD_LENGTH} characters when set; that rule is ` +
      `enforced where accounts are created, not here.`,
  })
  @ApiResponse({ status: 200, description: "Session issued." })
  @ApiResponse({ status: 401, description: "Credentials rejected." })
  async login(@Body() body: unknown, @Req() request: AuthenticatedRequest) {
    const parsed = loginSchema.safeParse(body);
    if (!parsed.success) throw AppError.validation("Invalid credentials payload", issues(parsed.error));

    const result = await this.auth.login({ ...parsed.data, origin: origin(request) });
    return success(result, meta(request));
  }

  @Post("refresh")
  @Public()
  @HttpCode(200)
  @ApiOperation({
    summary: "Rotate a refresh token",
    description:
      "Issues a new pair and invalidates the presented token. Re-presenting a " +
      "spent token revokes every session the account holds, because two live " +
      "copies of one token means one of them was stolen.",
  })
  async refresh(@Body() body: unknown, @Req() request: AuthenticatedRequest) {
    const parsed = refreshSchema.safeParse(body);
    if (!parsed.success) throw AppError.validation("Invalid refresh payload", issues(parsed.error));

    const result = await this.auth.refresh({
      refreshToken: parsed.data.refreshToken,
      origin: origin(request),
    });
    return success(result, meta(request));
  }

  @Post("logout")
  @AllowPrincipals("user")
  @HttpCode(204)
  @ApiOperation({ summary: "End the current session" })
  async logout(@Tenant() tenant: TenantContext, @Req() request: AuthenticatedRequest): Promise<void> {
    if (tenant.sessionId) await this.auth.logout(tenant.sessionId, origin(request));
  }

  @Get("me")
  @AllowPrincipals("user")
  @ApiOperation({
    summary: "The signed-in user, their role and what it permits",
    description:
      "The console renders from this: the permission list here is the one the " +
      "API enforces, so a button that is hidden and an action that is refused " +
      "can never disagree.",
  })
  async me(
    @Tenant() tenant: TenantContext,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<unknown>> {
    const profile = await this.auth.profileFor(tenant.userId!, tenant.organizationId);
    return success(profile, meta(request));
  }
}

function origin(request: AuthenticatedRequest): RequestOrigin {
  return {
    // `req.ip` honours `trust proxy`, which is off by default — so this is the
    // socket address unless the deployment has explicitly opted into trusting
    // a forwarding header. Trusting `X-Forwarded-For` unconditionally would let
    // any caller write their own address into the audit log.
    ip: request.ip ?? null,
    userAgent: typeof request.headers["user-agent"] === "string" ? request.headers["user-agent"] : null,
    requestId: typeof request.headers["x-request-id"] === "string" ? request.headers["x-request-id"] : null,
  };
}

function meta(request: AuthenticatedRequest) {
  return {
    requestId: (request.headers["x-request-id"] as string | undefined) ?? "unknown",
    generatedAt: Date.now(),
  };
}

function issues(error: z.ZodError): string {
  return error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ");
}
