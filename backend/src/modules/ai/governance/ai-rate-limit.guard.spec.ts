import { describe, expect, it } from "vitest";

import { AppError } from "../../../common/errors/app-error";
import { MemoryRateLimiter } from "../../../infrastructure/rate-limit/memory-rate-limiter";
import { TENANT_CONTEXT_KEY } from "../../auth/tenant-context";
import type { AppConfigService } from "../../../config/config.service";
import type { Clock } from "../../../ports";
import { AiRateLimitGuard } from "./ai-rate-limit.guard";

function fakeContext(organizationId: string | null): {
  switchToHttp: () => { getRequest: () => Record<string | symbol, unknown> };
} {
  return {
    switchToHttp: () => ({
      getRequest: () =>
        organizationId
          ? { [TENANT_CONTEXT_KEY]: { organizationId, kind: "user", scopes: [] } }
          : {},
    }),
  };
}

describe("AiRateLimitGuard", () => {
  it("allows up to the configured quota and then 429s", async () => {
    const limiter = new MemoryRateLimiter({ now: () => 1_000 } as Clock);
    const config = { get: () => 2 } as unknown as AppConfigService;
    const guard = new AiRateLimitGuard(config, limiter);
    const context = fakeContext("org_test") as never;

    expect(await guard.canActivate(context)).toBe(true);
    expect(await guard.canActivate(context)).toBe(true);
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(AppError);
    try {
      await guard.canActivate(context);
    } catch (error) {
      expect((error as AppError).code).toBe("rate_limited");
      expect((error as AppError).status).toBe(429);
    }
  });

  it("passes through unauthenticated requests so the auth guard can 401", async () => {
    const guard = new AiRateLimitGuard(
      { get: () => 1 } as unknown as AppConfigService,
      new MemoryRateLimiter({ now: () => 1 } as Clock),
    );
    expect(await guard.canActivate(fakeContext(null) as never)).toBe(true);
  });
});
