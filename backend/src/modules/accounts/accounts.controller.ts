import { Body, Controller, HttpCode, Post, Req, UseGuards } from "@nestjs/common";
import { ApiHeader, ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";

import { parseCreateAccountRequest } from "./account-request";
import { AccountsService, type CreatedAccount } from "./accounts.service";
import { Public } from "../auth/decorators";
import { PublicRateLimitGuard } from "../../common/guards/public-rate-limit.guard";
import { PROVISIONING_HEADER, ProvisioningGuard } from "../auth/provisioning.guard";
import { success, type SuccessEnvelope } from "../../common/http/envelope";
import type { AuthenticatedRequest } from "../auth/tenant-context";

/**
 * Account provisioning.
 *
 * The one endpoint with no tenant context, because it is what produces one. It
 * is authenticated by the operator provisioning token instead, and rate
 * limited by IP so a leaked token cannot mint tenants without bound.
 */
@ApiTags("accounts")
@Controller("accounts")
export class AccountsController {
  constructor(private readonly accounts: AccountsService) {}

  @Post()
  // Not unauthenticated: `ProvisioningGuard` demands the operator token. This
  // opts out of the *tenant* credential the global guard would otherwise
  // require, which is impossible to hold here — this endpoint is what produces
  // one. Without it the route answered 401 to every caller, including a
  // correctly configured operator.
  @Public()
  @UseGuards(PublicRateLimitGuard, ProvisioningGuard)
  @HttpCode(201)
  @ApiOperation({
    summary: "Create an organization and its first API key",
    description:
      "Provisions a tenant. The response carries the plaintext API key and the webhook " +
      "signing secret exactly once — only their digests are stored, so neither can be " +
      "recovered afterwards. Losing them means issuing a new key, not looking the old one up.",
  })
  @ApiHeader({ name: PROVISIONING_HEADER, required: true })
  @ApiResponse({ status: 201, description: "Organization created." })
  @ApiResponse({ status: 401, description: "Provisioning token missing, wrong, or not configured." })
  @ApiResponse({ status: 409, description: "The slug is already held by another organization." })
  @ApiResponse({ status: 422, description: "Body does not satisfy the account schema." })
  async create(
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<SuccessEnvelope<CreatedAccount>> {
    const parsed = parseCreateAccountRequest(body);
    const created = await this.accounts.create(parsed);

    return success(created, {
      requestId: (request.headers["x-request-id"] as string | undefined) ?? "unknown",
      generatedAt: Date.now(),
    });
  }
}
