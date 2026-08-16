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
 */

const loginSchema = z.object({
  email: z.string().trim().email().max(320),
  password: z.string().min(1).max(256),
  /** Optional: which workspace to sign in to when a person belongs to several. */
  organizationId: z.string().trim().max(64).optional(),
});

const refreshSchema = z.object({
  refreshToken: z.string().min(1).max(512),
});

@ApiTags("auth")
@Controller("auth")
export class AuthController {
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
