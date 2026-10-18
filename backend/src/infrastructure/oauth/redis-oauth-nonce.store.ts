import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import Redis from "ioredis";

import { AppConfigService } from "../../config/config.service";
import type { OAuthNonceStore } from "../../ports";

@Injectable()
export class RedisOAuthNonceStore implements OAuthNonceStore, OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisOAuthNonceStore.name);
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

  async reserve(nonce: string, ttlMs: number): Promise<boolean> {
    const result = await this.client.set(this.key(nonce), "1", "PX", ttlMs, "NX");
    return result === "OK";
  }

  async consume(nonce: string): Promise<boolean> {
    const value = await this.client.getdel(this.key(nonce));
    return value === "1";
  }

  async onModuleDestroy(): Promise<void> {
    try {
      await this.client.quit();
    } catch (error) {
      this.logger.warn({ error }, "oauth nonce store disconnect failed");
    }
  }

  private key(nonce: string): string {
    return `oauth:nonce:${nonce}`;
  }
}
