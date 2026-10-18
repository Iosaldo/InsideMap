import { Inject, Injectable } from "@nestjs/common";

import { CLOCK, type Clock, type RateLimitResult, type RateLimiter } from "../../ports";

const MAX_TRACKED_KEYS = 20_000;

interface Window {
  count: number;
  resetAt: number;
}

/**
 * In-process counter. Correct for a single instance and for tests; N replicas
 * each have their own map, which is why production uses the Redis adapter.
 */
@Injectable()
export class MemoryRateLimiter implements RateLimiter {
  private readonly windows = new Map<string, Window>();

  constructor(@Inject(CLOCK) private readonly clock: Clock) {}

  async hit(key: string, limit: number, windowMs: number): Promise<RateLimitResult> {
    const now = this.clock.now();
    const existing = this.windows.get(key);

    if (!existing || existing.resetAt <= now) {
      this.evictIfNeeded(now);
      this.windows.set(key, { count: 1, resetAt: now + windowMs });
      return { allowed: true, retryAfterSeconds: 0 };
    }

    if (existing.count >= limit) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
      };
    }

    existing.count += 1;
    return { allowed: true, retryAfterSeconds: 0 };
  }

  private evictIfNeeded(now: number): void {
    if (this.windows.size < MAX_TRACKED_KEYS) return;
    for (const [key, window] of this.windows) {
      if (window.resetAt <= now) this.windows.delete(key);
    }
  }
}
