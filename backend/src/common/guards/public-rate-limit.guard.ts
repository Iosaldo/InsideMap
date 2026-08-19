import { CanActivate, Inject, Injectable, type ExecutionContext } from "@nestjs/common";

import { AppError } from "../errors/app-error";
import { AppConfigService } from "../../config/config.service";
import { CLOCK, type Clock } from "../../ports";
import type { AuthenticatedRequest } from "../../modules/auth/tenant-context";

/**
 * Rate limiting for the endpoints that have no tenant yet.
 *
 * `RateLimitGuard` keys on the organization, which is exactly what sign-in,
 * signup and verification do not have — they run before a credential exists, so
 * that guard has nothing to count and lets everything through. The result was a
 * gap in the obvious place: unlimited password guesses, and unlimited account
 * creation.
 *
 * This one keys on the client address instead. That is a weaker key — a NAT
 * shares one, and an attacker with addresses to spare evades it — but the point
 * is not to make abuse impossible, it is to make a script that tries ten
 * thousand passwords stop being free. Anything stronger belongs at the edge,
 * where the real client address is actually known.
 */

const WINDOW_MS = 60_000;

/** Bounds memory under a burst of distinct addresses. */
const MAX_TRACKED_CLIENTS = 20_000;

interface Window {
  count: number;
  resetAt: number;
}

@Injectable()
export class PublicRateLimitGuard implements CanActivate {
  private readonly windows = new Map<string, Window>();

  constructor(
    private readonly config: AppConfigService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    if (context.getType() !== "http") return true;

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const limit = this.config.get("AUTH_RATE_LIMIT_PER_MINUTE");
    const now = this.clock.now();

    /**
     * `req.ip` honours Express's `trust proxy`, which is off unless a
     * deployment turns it on. Trusting `X-Forwarded-For` by default would let
     * any caller pick their own key and opt out of the limit entirely — which
     * is worse than not having one, because it looks like protection.
     */
    const key = `${request.ip ?? "unknown"}|${request.path}`;
    const existing = this.windows.get(key);

    if (!existing || existing.resetAt <= now) {
      this.evictIfNeeded(now);
      this.windows.set(key, { count: 1, resetAt: now + WINDOW_MS });
      return true;
    }

    if (existing.count >= limit) {
      throw AppError.rateLimited(Math.max(1, Math.ceil((existing.resetAt - now) / 1000)));
    }

    existing.count += 1;
    return true;
  }

  private evictIfNeeded(now: number): void {
    if (this.windows.size < MAX_TRACKED_CLIENTS) return;
    for (const [key, window] of this.windows) {
      if (window.resetAt <= now) this.windows.delete(key);
    }
  }
}
