import { Inject, Injectable, type ExecutionContext, CanActivate } from "@nestjs/common";

import { AppError } from "../errors/app-error";
import { AppConfigService } from "../../config/config.service";
import { RATE_LIMITER, type RateLimiter } from "../../ports";
import type { AuthenticatedRequest } from "../../modules/auth/tenant-context";

/**
 * Rate limiting for the endpoints that have no tenant yet.
 *
 * `RateLimitGuard` keys on the organization, which is exactly what sign-in,
 * signup, OAuth callbacks and unsigned webhooks do not have. This one keys on
 * the client address.
 *
 * Counters live on `RATE_LIMITER` (Redis when the stream driver is Redis) so N
 * replicas share one budget. A Redis blip fails closed: a 503 is better than
 * multiplying the budget by the replica count.
 */

const WINDOW_MS = 60_000;

@Injectable()
export class PublicRateLimitGuard implements CanActivate {
  constructor(
    private readonly config: AppConfigService,
    @Inject(RATE_LIMITER) private readonly limiter: RateLimiter,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== "http") return true;

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const path = request.path ?? "";
    const limit = path.endsWith("/accounts")
      ? this.config.get("ACCOUNTS_RATE_LIMIT_PER_MINUTE")
      : this.config.get("AUTH_RATE_LIMIT_PER_MINUTE");

    /**
     * `req.ip` honours Express's `trust proxy`, which is off unless a
     * deployment turns it on. Trusting `X-Forwarded-For` by default would let
     * any caller pick their own key and opt out of the limit entirely — which
     * is worse than not having one, because it looks like protection.
     */
    const key = `${request.ip ?? "unknown"}|${path}`;

    let result;
    try {
      result = await this.limiter.hit(key, limit, WINDOW_MS);
    } catch {
      throw AppError.dependencyUnavailable("Rate limiter is unavailable.");
    }

    if (!result.allowed) {
      throw AppError.rateLimited(result.retryAfterSeconds);
    }

    return true;
  }
}
