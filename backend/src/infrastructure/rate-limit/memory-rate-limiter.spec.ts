import { describe, expect, it } from "vitest";

import { MemoryRateLimiter } from "./memory-rate-limiter";

describe("MemoryRateLimiter", () => {
  it("shares one budget across callers of the same instance", async () => {
    let now = 1_000;
    const limiter = new MemoryRateLimiter({ now: () => now });

    const first = await limiter.hit("ip|/auth/login", 2, 60_000);
    const second = await limiter.hit("ip|/auth/login", 2, 60_000);
    const third = await limiter.hit("ip|/auth/login", 2, 60_000);

    expect(first.allowed).toBe(true);
    expect(second.allowed).toBe(true);
    expect(third.allowed).toBe(false);
    expect(third.retryAfterSeconds).toBeGreaterThan(0);

    now += 60_000;
    const afterWindow = await limiter.hit("ip|/auth/login", 2, 60_000);
    expect(afterWindow.allowed).toBe(true);
  });
});
