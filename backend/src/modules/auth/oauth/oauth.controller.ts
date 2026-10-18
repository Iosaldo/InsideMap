import { Controller, Get, Param, Query, Redirect, Req, UseGuards } from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { z } from "zod";

import { OAuthService } from "./oauth.service";
import { Public } from "../decorators";
import { PublicRateLimitGuard } from "../../../common/guards/public-rate-limit.guard";
import { AppConfigService } from "../../../config/config.service";
import { AppError } from "../../../common/errors/app-error";
import type { AuthenticatedRequest } from "../tenant-context";

/**
 * The OAuth round trip.
 *
 * Both routes are `@Public()` — they exist to produce a credential, so they
 * cannot require one — and both end in a redirect rather than a JSON body,
 * because the browser is being sent here by a link and needs somewhere to land.
 *
 * Tokens are handed to the console through a one-time fragment on the redirect,
 * not as query parameters: a query string ends up in server logs, in the
 * `Referer` header of the next request, and in browser history, and a session
 * token in any of those is a session token that outlives the sign-in.
 */

const startQuerySchema = z.object({
  /** Where to land after signing in. Same-origin paths only; validated in the service. */
  redirectTo: z.string().max(512).optional(),
});

const callbackQuerySchema = z.object({
  code: z.string().min(1).max(2_048).optional(),
  state: z.string().min(1).max(4_096).optional(),
  /** Providers report a refusal here rather than by failing the request. */
  error: z.string().max(200).optional(),
});

const providerSchema = z.string().trim().min(1).max(32).regex(/^[a-z]+$/);

@ApiTags("auth")
@Controller("auth/oauth")
export class OAuthController {
  constructor(
    private readonly oauth: OAuthService,
    private readonly config: AppConfigService,
  ) {}

  @Get(":provider")
  @Public()
  @UseGuards(PublicRateLimitGuard)
  @Redirect()
  @ApiOperation({
    summary: "Begin signing in with an external provider",
    description:
      "Redirects to the provider's consent screen. The `state` is an encrypted, " +
      "authenticated blob carrying the PKCE verifier and an expiry, so the flow " +
      "needs no server-side session and a tampered state fails to decrypt rather " +
      "than decrypting into something attacker-chosen.",
  })
  @ApiResponse({ status: 302, description: "Redirect to the provider." })
  @ApiResponse({ status: 404, description: "No such provider." })
  @ApiResponse({ status: 503, description: "The provider is not configured on this deployment." })
  async start(
    @Param("provider") provider: string,
    @Query() query: unknown,
  ): Promise<{ url: string; statusCode: number }> {
    const name = providerSchema.safeParse(provider);
    if (!name.success) throw AppError.notFound("provider");

    const parsed = startQuerySchema.safeParse(query);
    if (!parsed.success) throw AppError.validation("Invalid query");

    const redirect = await this.oauth.begin(name.data, parsed.data.redirectTo ?? "/dashboard");

    // 302 rather than 307: this is a GET being redirected to a GET, and 307's
    // method-preserving semantics are irrelevant here.
    return { url: redirect.url, statusCode: 302 };
  }

  @Get(":provider/callback")
  @Public()
  @UseGuards(PublicRateLimitGuard)
  @Redirect()
  @ApiOperation({
    summary: "Complete the round trip",
    description:
      "Exchanges the authorization code and issues a session. An address that " +
      "already has an account is linked only when the provider asserts it is " +
      "verified — otherwise the person is sent back to sign in with their " +
      "password, because anyone can claim an unverified address at a provider.",
  })
  @ApiResponse({ status: 302, description: "Redirect back to the console." })
  async callback(
    @Param("provider") provider: string,
    @Query() query: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<{ url: string; statusCode: number }> {
    const name = providerSchema.safeParse(provider);
    if (!name.success) throw AppError.notFound("provider");

    const parsed = callbackQuerySchema.safeParse(query);
    if (!parsed.success) return this.back("invalid_request");

    // The person declined at the provider, or the provider refused. Not an
    // error on our side, so it lands on the sign-in page rather than a 500.
    if (parsed.data.error) return this.back("provider_declined");
    if (!parsed.data.code || !parsed.data.state) return this.back("invalid_request");

    const { outcome, redirectTo } = await this.oauth.complete(
      name.data,
      parsed.data.code,
      parsed.data.state,
      origin(request),
    );

    switch (outcome.kind) {
      case "signed-in": {
        if (outcome.session.status === "email_verification_required") {
          return this.back("check_inbox");
        }

        if (outcome.session.status !== "authenticated") {
          const fragment = new URLSearchParams({
            mfa_token: outcome.session.mfaToken,
            mfa_status: outcome.session.status,
            expires_in: String(outcome.session.expiresIn),
            next: redirectTo,
          });
          return {
            url: `${this.config.get("CONSOLE_URL")}/login/callback#${fragment.toString()}`,
            statusCode: 302,
          };
        }

        // The console exchanges this fragment for cookies and strips it from
        // the URL. A fragment never reaches the server, so unlike a query
        // parameter it cannot land in an access log.
        const fragment = new URLSearchParams({
          access_token: outcome.session.accessToken,
          refresh_token: outcome.session.refreshToken,
          expires_in: String(outcome.session.expiresIn),
          next: redirectTo,
        });

        return {
          url: `${this.config.get("CONSOLE_URL")}/login/callback#${fragment.toString()}`,
          statusCode: 302,
        };
      }

      case "link-refused":
        return this.back("email_not_verified");

      case "no-account":
        return this.back("no_account");
    }
  }

  /** Back to the sign-in page with a reason the console can explain. */
  private back(reason: string): { url: string; statusCode: number } {
    return {
      url: `${this.config.get("CONSOLE_URL")}/login?oauth_error=${encodeURIComponent(reason)}`,
      statusCode: 302,
    };
  }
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
