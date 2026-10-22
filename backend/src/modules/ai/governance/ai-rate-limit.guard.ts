import { CanActivate, Inject, Injectable, type ExecutionContext } from "@nestjs/common";

import { AppConfigService } from "../../../config/config.service";
import { AppError } from "../../../common/errors/app-error";
import { TENANT_CONTEXT_KEY, type AuthenticatedRequest } from "../../auth/tenant-context";
import { RATE_LIMITER, type RateLimiter } from "../../../ports";

const MINUTE_MS = 60_000;

/**
 * Per-tenant quota for `/ai/*`.
 *
 * Separate from ingest: a flood of chat turns must not be allowed just
 * because the organisation still has event budget, and a quiet chat user
 * must not be blocked by an ingestion spike. Fails closed if the limiter
 * is down — a 503 is better than unbounded GPU spend.
 */
@Injectable()
export class AiRateLimitGuard implements CanActivate {
  constructor(
    private readonly config: AppConfigService,
    @Inject(RATE_LIMITER) private readonly limiter: RateLimiter,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const tenant = request[TENANT_CONTEXT_KEY];
    if (!tenant) return true;

    const limit = this.config.get("AI_RATE_LIMIT_PER_MINUTE");
    let result;
    try {
      result = await this.limiter.hit(`ai:${tenant.organizationId}`, limit, MINUTE_MS);
    } catch {
      throw AppError.dependencyUnavailable("Rate limiter is unavailable.");
    }
    if (!result.allowed) throw AppError.rateLimited(result.retryAfterSeconds);
    return true;
  }
}
