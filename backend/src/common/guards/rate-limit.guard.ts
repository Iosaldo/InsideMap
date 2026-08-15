import { CanActivate, Inject, Injectable, type ExecutionContext } from "@nestjs/common";

import { AppError } from "../errors/app-error";
import { AppConfigService } from "../../config/config.service";
import { CLOCK, type Clock } from "../../ports";
import { TENANT_CONTEXT_KEY, type AuthenticatedRequest } from "../../modules/auth/tenant-context";

/**
 * Per-tenant rate limiting.
 *
 * A sliding-window counter keyed by organization, so one tenant's traffic spike
 * cannot exhaust capacity for everyone else. Keyed by tenant rather than by IP
 * because a single integration behind one NAT is the normal case, and IP-keyed
 * limits would either throttle a legitimate customer or be trivially evaded.
 *
 * State is in-process, which is correct for a single instance and *not*
 * sufficient across a horizontally scaled deployment — with N replicas the
 * effective limit is N times the configured one. The Redis-backed counter that
 * fixes this is the same interface; see docs/security.md.
 */

interface Window {
  count: number;
  resetAt: number;
}

const WINDOW_MS = 60_000;

/** Bounds memory if a burst of distinct tenants is seen. */
const MAX_TRACKED_TENANTS = 10_000;

@Injectable()
export class RateLimitGuard implements CanActivate {
  private readonly windows = new Map<string, Window>();

  constructor(
    private readonly config: AppConfigService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const tenant = request[TENANT_CONTEXT_KEY];

    // Runs after authentication; an unauthenticated request has already been
    // rejected, so there is nothing to attribute a quota to.
    if (!tenant) return true;

    const limit = this.config.get("INGEST_RATE_LIMIT_PER_MINUTE");
    const now = this.clock.now();
    const key = tenant.organizationId;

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
    if (this.windows.size < MAX_TRACKED_TENANTS) return;
    for (const [key, window] of this.windows) {
      if (window.resetAt <= now) this.windows.delete(key);
    }
  }
}
