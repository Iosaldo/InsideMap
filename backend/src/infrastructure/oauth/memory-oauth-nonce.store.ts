import { Inject, Injectable } from "@nestjs/common";

import { CLOCK, type Clock, type OAuthNonceStore } from "../../ports";

const MAX_TRACKED = 20_000;

/**
 * In-process one-shot nonces. Correct for tests and a single replica.
 */
@Injectable()
export class MemoryOAuthNonceStore implements OAuthNonceStore {
  private readonly entries = new Map<string, number>();

  constructor(@Inject(CLOCK) private readonly clock: Clock) {}

  async reserve(nonce: string, ttlMs: number): Promise<boolean> {
    const now = this.clock.now();
    this.evict(now);
    const expiresAt = this.entries.get(nonce);
    if (expiresAt !== undefined && expiresAt > now) return false;
    this.entries.set(nonce, now + ttlMs);
    return true;
  }

  async consume(nonce: string): Promise<boolean> {
    const now = this.clock.now();
    const expiresAt = this.entries.get(nonce);
    this.entries.delete(nonce);
    return expiresAt !== undefined && expiresAt > now;
  }

  private evict(now: number): void {
    if (this.entries.size < MAX_TRACKED) return;
    for (const [key, expiresAt] of this.entries) {
      if (expiresAt <= now) this.entries.delete(key);
    }
  }
}
