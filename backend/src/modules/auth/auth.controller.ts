import { Body, Controller, Get, HttpCode, Post, Req, UseGuards } from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { z } from "zod";

import { AuthService, type RequestOrigin } from "./auth.service";
import { AllowPrincipals, Public } from "./decorators";
import { PublicRateLimitGuard } from "../../common/guards/public-rate-limit.guard";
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

/**
 * Signup.
 *
 * Flat rather than nested, because this is a form: one screen, four fields. The
 * shape is reassembled into the account request the provisioning path already
 * takes, so both doors — a person signing up and an operator provisioning —
 * converge on one implementation rather than drifting apart.
 */
const signupSchema = z.object({
  organizationName: z.string().trim().min(2).max(120),
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().toLowerCase().email().max(320),
  password: z.string().min(MIN_PASSWORD_LENGTH).max(512),
});

const verifyEmailSchema = z.object({
  token: z.string().min(1).max(512),
});

@ApiTags("auth")
@Controller("auth")
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post("signup")
  @Public()
  @UseGuards(PublicRateLimitGuard)
  @HttpCode(201)
  @ApiOperation({
    summary: "Create an organization and sign in as its owner",
    description:
      "Self-service registration. Creates the organization, its owner and its " +
      "first API key in one write, then issues a session — so the person who " +
      "signed up lands in their console rather than at a second form. The key, " +
      "the webhook secret and the verification token are returned exactly once.",
  })
  @ApiResponse({ status: 201, description: "Account created and session issued." })
  @ApiResponse({ status: 409, description: "The address or the derived slug is already taken." })
  @ApiResponse({ status: 422, description: "Body does not satisfy the signup schema." })
  async signup(@Body() body: unknown, @Req() request: AuthenticatedRequest) {
    const parsed = signupSchema.safeParse(body);
    if (!parsed.success) throw AppError.invalidPayload("Invalid signup payload", issues(parsed.error));

    const result = await this.auth.signup({
      organizationName: parsed.data.organizationName,
      owner: {
        name: parsed.data.name,
        email: parsed.data.email,
        password: parsed.data.password,
      },
      origin: origin(request),
    });

    return success(result, meta(request));
  }

  @Post("verify-email")
  @Public()
  @UseGuards(PublicRateLimitGuard)
  @HttpCode(200)
  @ApiOperation({
    summary: "Redeem an email verification link",
    description:
      "Public because the link is followed by whoever received it, who may not " +
      "be signed in on that device. The token is the proof.",
  })
  @ApiResponse({ status: 200, description: "Address verified." })
  @ApiResponse({ status: 400, description: "Token unknown, expired, or already used." })
  async verifyEmail(@Body() body: unknown, @Req() request: AuthenticatedRequest) {
    const parsed = verifyEmailSchema.safeParse(body);
    if (!parsed.success) throw AppError.validation("Invalid verification payload", issues(parsed.error));

    await this.auth.verifyEmail(parsed.data.token);
    return success({ verified: true }, meta(request));
  }

  @Post("verification-link")
  @AllowPrincipals("user")
  @HttpCode(200)
  @ApiOperation({
    summary: "Issue a fresh verification link for the signed-in user",
    description:
      "There is no email infrastructure yet, so a link that is lost cannot be " +
      "resent — it has to be reissued. Issuing one invalidates the previous.",
  })
  async reissueVerification(
    @Tenant() tenant: TenantContext,
    @Req() request: AuthenticatedRequest,
  ) {
    const result = await this.auth.reissueVerification(tenant.userId!);
    return success(result, meta(request));
  }

  @Post("login")
  @Public()
  @UseGuards(PublicRateLimitGuard)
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
