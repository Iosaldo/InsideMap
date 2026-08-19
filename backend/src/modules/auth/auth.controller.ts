<<<<<<< HEAD
import { Body, Controller, Get, Post, Req, UseGuards } from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { z } from "zod";

import { AppError } from "../../common/errors/app-error";
import { success, type SuccessEnvelope } from "../../common/http/envelope";
import { requestMeta } from "../../common/http/request-meta";
import { permissionsFor } from "../../domain/identity/permissions";
import { CLOCK, type Clock } from "../../ports";
import { AuthService, type Session, type SessionContext } from "./auth.service";
import { SessionGuard, sessionOf, type SessionRequest } from "./session-guard";
import { Inject } from "@nestjs/common";

/**
 * Sessions.
 *
 * The refresh token is returned in the body rather than set as a cookie. The
 * console holds it in its server-side proxy, not in the browser, so a cookie
 * would put a long-lived credential somewhere the console has deliberately
 * arranged for it not to be. A different client — a mobile app — would make the
 * same choice for its own reasons.
=======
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
>>>>>>> origin/main
 */

const loginSchema = z.object({
  email: z.string().trim().email().max(320),
<<<<<<< HEAD
  password: z.string().min(1).max(256),
  /** Optional: which workspace to sign in to when a person belongs to several. */
  organizationId: z.string().trim().max(64).optional(),
=======
  // Only a bound is enforced on the way in. The minimum length belongs to
  // registration; rejecting a short password at login would tell the caller
  // something about the stored one.
  password: z.string().min(1).max(512),
  /** Required only for a person who belongs to more than one organization. */
  organizationId: z.string().trim().min(1).max(64).optional(),
>>>>>>> origin/main
});

const refreshSchema = z.object({
  refreshToken: z.string().min(1).max(512),
});

@ApiTags("auth")
@Controller("auth")
export class AuthController {
<<<<<<< HEAD
  constructor(
    private readonly auth: AuthService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  @Post("login")
  @ApiOperation({
    summary: "Exchange credentials for a session",
    description:
      "A wrong password and an unknown email return the same error and take the " +
      "same time. Distinguishing them would make this endpoint a user-enumeration API.",
  })
  @ApiResponse({ status: 401, description: "Email or password is incorrect." })
  async login(
    @Body() body: unknown,
    @Req() request: SessionRequest,
  ): Promise<SuccessEnvelope<Session>> {
    const parsed = loginSchema.safeParse(body);
    if (!parsed.success) {
      // Deliberately vague: naming the offending field tells an attacker which
      // half of a credential pair was well-formed.
      throw AppError.validation("Invalid credentials payload");
    }

    const session = await this.auth.login(
      parsed.data.email,
      parsed.data.password,
      contextOf(request),
      parsed.data.organizationId,
    );

    return success(session, requestMeta(request, this.clock.now()));
  }

  @Post("refresh")
  @ApiOperation({
    summary: "Rotate a session",
    description:
      "Every refresh issues a new token and revokes the presented one. " +
      "Presenting an already-rotated token revokes the entire family — two " +
      "parties holding one token means one of them stole it, and which is " +
      "unknowable.",
  })
  async refresh(
    @Body() body: unknown,
    @Req() request: SessionRequest,
  ): Promise<SuccessEnvelope<Session>> {
    const parsed = refreshSchema.safeParse(body);
    if (!parsed.success) throw AppError.validation("Invalid refresh payload");

    const session = await this.auth.refresh(parsed.data.refreshToken, contextOf(request));
    return success(session, requestMeta(request, this.clock.now()));
  }

  @Post("logout")
  @ApiOperation({
    summary: "End a session and every session rotated from it",
    description: "Idempotent: an unknown token is accepted rather than reported.",
  })
  async logout(
    @Body() body: unknown,
    @Req() request: SessionRequest,
  ): Promise<SuccessEnvelope<{ ended: true }>> {
    const parsed = refreshSchema.safeParse(body);
    if (!parsed.success) throw AppError.validation("Invalid logout payload");

    await this.auth.logout(parsed.data.refreshToken, contextOf(request));
    return success({ ended: true } as const, requestMeta(request, this.clock.now()));
  }

  @Get("me")
  @UseGuards(SessionGuard)
  @ApiOperation({
    summary: "The signed-in person, their role and what it permits",
    description:
      "Permissions are returned resolved rather than left for the client to " +
      "derive from the role. A client deriving them would be a second copy of " +
      "the matrix, free to disagree with the one that is enforced.",
  })
  async me(@Req() request: SessionRequest): Promise<
    SuccessEnvelope<{
      id: string;
      email: string;
      name: string;
      role: string;
      organizationId: string;
      permissions: string[];
    }>
  > {
    const session = sessionOf(request);

    return success(
      {
        id: session.userId,
        email: session.email,
        name: session.name,
        role: session.role,
        organizationId: session.organizationId,
        permissions: permissionsFor(session.role),
      },
      requestMeta(request, this.clock.now()),
    );
  }
}

function contextOf(request: SessionRequest): SessionContext {
  const forwarded = request.headers["x-forwarded-for"];
  const userAgent = request.headers["user-agent"];

  return {
    // The left-most entry is the client; everything after it is a proxy hop.
    ip: typeof forwarded === "string" ? (forwarded.split(",")[0]?.trim() ?? null) : null,
    userAgent: typeof userAgent === "string" ? userAgent.slice(0, 400) : null,
  };
}
=======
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
>>>>>>> origin/main
