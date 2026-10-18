import { describe, expect, it } from "vitest";

import { CircuitBreaker } from "./circuit-breaker";

describe("CircuitBreaker", () => {
  it("stays closed until three consecutive failures", () => {
    const breaker = new CircuitBreaker();
    const now = 1_000;

    expect(breaker.recordFailure("k", now)).toBe(false);
    expect(breaker.recordFailure("k", now)).toBe(false);
    expect(breaker.isOpen("k", now)).toBe(false);

    expect(breaker.recordFailure("k", now)).toBe(true);
    expect(breaker.isOpen("k", now)).toBe(true);
    expect(breaker.isOpen("k", now + 59_000)).toBe(true);
    expect(breaker.isOpen("k", now + 61_000)).toBe(false);
  });

  it("trips immediately with an explicit cooldown", () => {
    const breaker = new CircuitBreaker();
    breaker.trip("k", 1_000, 5_000);

    expect(breaker.isOpen("k", 1_000)).toBe(true);
    expect(breaker.isOpen("k", 6_000)).toBe(false);
  });

  it("closes on success and isolates keys", () => {
    const breaker = new CircuitBreaker();
    breaker.trip("a", 1_000, 60_000);
    breaker.recordFailure("b", 1_000);

    breaker.recordSuccess("a");

    expect(breaker.isOpen("a", 1_000)).toBe(false);
    expect(breaker.isOpen("b", 1_000)).toBe(false);
  });
});
