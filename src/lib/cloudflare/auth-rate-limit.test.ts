// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

import { limitAuthAttempt } from "./auth-rate-limit";

const request = (path: string, method = "POST") =>
  new Request(`https://console.test${path}`, { method, headers: { "cf-connecting-ip": "203.0.113.7" } });

describe("limitAuthAttempt", () => {
  it("answers 429 to a visitor over the limit", async () => {
    const limit = vi.fn().mockResolvedValue({ success: false });
    const response = await limitAuthAttempt(request("/api/auth/login"), { limit });
    expect(response?.status).toBe(429);
    expect(limit).toHaveBeenCalledWith({ key: "203.0.113.7" });
  });

  it("lets a visitor under the limit through", async () => {
    const limit = vi.fn().mockResolvedValue({ success: true });
    expect(await limitAuthAttempt(request("/api/auth/signup"), { limit })).toBeNull();
  });

  it("does not count pages or session upkeep", async () => {
    const limit = vi.fn();
    for (const req of [request("/login", "GET"), request("/api/auth/refresh"), request("/api/auth/logout")]) {
      expect(await limitAuthAttempt(req, { limit })).toBeNull();
    }
    expect(limit).not.toHaveBeenCalled();
  });
});
