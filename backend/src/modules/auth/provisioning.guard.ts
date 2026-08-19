import { createHash, timingSafeEqual } from "node:crypto";

import { CanActivate, Injectable, type ExecutionContext } from "@nestjs/common";
import type { Request } from "express";

import { AppError } from "../../common/errors/app-error";
import { AppConfigService } from "../../config/config.service";

/**
 * Authenticates account provisioning.
 *
 * Creating a tenant is the one operation that cannot present a tenant
 * credential — the tenant is what it produces. So it is gated by a single
 * operator token held in configuration, and by nothing derived from the request
 * body.
 *
 * The guard fails closed: with no token configured the endpoint rejects
 * everything rather than defaulting to open. An unconfigured deployment that
 * quietly accepted anonymous tenant creation would be a much worse outcome than
 * one that returns 401 until an operator opts in.
 *
 * Note that this establishes *no* tenant context. The handler behind it is
 * therefore the only one in the system that must not use `@Tenant()`, which is
 * exactly right: there is no tenant yet.
 */

export const PROVISIONING_HEADER = "x-provisioning-token";

@Injectable()
export class ProvisioningGuard implements CanActivate {
  constructor(private readonly config: AppConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();

    const configured = this.config.get("PROVISIONING_TOKEN");
    if (!configured) {
      throw AppError.unauthenticated(
        "Account provisioning is disabled. Set PROVISIONING_TOKEN to enable it.",
      );
    }

    const header = request.headers[PROVISIONING_HEADER];
    const presented = typeof header === "string" ? header.trim() : "";
    if (presented.length === 0) {
      throw AppError.unauthenticated(
        `Provide the provisioning token via the ${PROVISIONING_HEADER} header.`,
      );
    }

    if (!this.matches(presented, configured)) throw AppError.invalidProvisioningToken();

    return true;
  }

  /**
   * Constant-time comparison over digests rather than over the tokens
   * themselves, so that a length difference is not observable either — the
   * digests are always 32 bytes whatever was presented.
   */
  private matches(presented: string, configured: string): boolean {
    const a = createHash("sha256").update(presented, "utf8").digest();
    const b = createHash("sha256").update(configured, "utf8").digest();
    return timingSafeEqual(a, b);
  }
}
