import { CanActivate, Injectable, type ExecutionContext } from "@nestjs/common";

import { TENANT_CONTEXT_KEY, type AuthenticatedRequest } from "../../modules/auth/tenant-context";
import { EntitlementsService } from "../../modules/entitlements/entitlements.service";

/**
 * Per-tenant ingest quota.
 *
 * Delegates to `EntitlementsService.consumeIngest` so the per-minute budget is
 * the plan's, not a global env default, while the env value remains a process
 * ceiling. Fails closed if Redis is down: a 503 is better than accepting an
 * unbounded flood.
 */
@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(private readonly entitlements: EntitlementsService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const tenant = request[TENANT_CONTEXT_KEY];

    // Runs after authentication; an unauthenticated request has already been
    // rejected, so there is nothing to attribute a quota to.
    if (!tenant) return true;

    await this.entitlements.consumeIngest(tenant.organizationId);
    return true;
  }
}
