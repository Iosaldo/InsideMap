import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import Redis from "ioredis";

import { AppConfigService } from "../../config/config.service";
import type { RateLimitResult, RateLimiter } from "../../ports";

/**
 * Shared sliding window via INCR + PEXPIRE.
 *
 * The first hit on a key sets the TTL; later hits in the same window share that
 * expiry. Two API processes therefore share one budget rather than multiplying
 * it by the replica count.
 */
@Injectable()
export class RedisRateLimiter implements RateLimiter, OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisRateLimiter.name);
  private readonly client: Redis;

  constructor(config: AppConfigService) {
    this.client = new Redis(config.get("REDIS_URL") ?? "redis://localhost:6379", {
      maxRetriesPerRequest: 2,
      enableOfflineQueue: false,
      lazyConnect: true,
    });
  }

  async onModuleInit(): Promise<void> {
    await this.client.connect();
  }

  async hit(key: string, limit: number, windowMs: number): Promise<RateLimitResult> {
    const redisKey = `rl:${key}`;
    const count = await this.client.incr(redisKey);
    if (count === 1) await this.client.pexpire(redisKey, windowMs);

    if (count > limit) {
      const ttl = await this.client.pttl(redisKey);
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil(Math.max(ttl, 0) / 1000)),
      };
    }

    return { allowed: true, retryAfterSeconds: 0 };
  }

  async onModuleDestroy(): Promise<void> {
    try {
      await this.client.quit();
    } catch (error) {
      this.logger.warn({ error }, "redis rate limiter disconnect failed");
    }
  }
}
