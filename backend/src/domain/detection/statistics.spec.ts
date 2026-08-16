import { describe, expect, it } from "vitest";

import {
  initialEwmaState,
  normalCdf,
  proportionZScore,
  quantile,
  standardDeviation,
  updateEwma,
} from "./statistics";

describe("normalCdf", () => {
  it("matches known values of the standard normal distribution", () => {
    expect(normalCdf(0)).toBeCloseTo(0.5, 6);
    expect(normalCdf(1)).toBeCloseTo(0.8413447, 5);
    expect(normalCdf(1.96)).toBeCloseTo(0.9750021, 5);
    expect(normalCdf(-1.96)).toBeCloseTo(0.0249979, 5);
    expect(normalCdf(3)).toBeCloseTo(0.9986501, 5);
  });

  it("is symmetric about zero", () => {
    for (const z of [0.25, 0.8, 1.5, 2.7]) {
      expect(normalCdf(z) + normalCdf(-z)).toBeCloseTo(1, 6);
    }
  });
});

describe("quantile", () => {
  it("interpolates linearly between order statistics (R-7)", () => {
    // p50 of [1,2,3,4] sits between 2 and 3.
    expect(quantile([1, 2, 3, 4], 0.5)).toBeCloseTo(2.5, 6);
    expect(quantile([1, 2, 3, 4], 0.25)).toBeCloseTo(1.75, 6);
  });

  it("returns the extremes at the bounds and is order-independent", () => {
    expect(quantile([5, 1, 9, 3], 0)).toBe(1);
    expect(quantile([5, 1, 9, 3], 1)).toBe(9);
    expect(quantile([3, 1, 2], 0.5)).toBe(quantile([1, 2, 3], 0.5));
  });

  it("handles the degenerate empty case without throwing", () => {
    expect(quantile([], 0.95)).toBe(0);
  });
});

describe("proportionZScore", () => {
  it("returns roughly zero when the observed rate matches the reference", () => {
    expect(Math.abs(proportionZScore(5, 100, 0.05))).toBeLessThan(0.5);
  });

  it("grows as the observed rate rises above the reference", () => {
    const modest = proportionZScore(10, 100, 0.05);
    const large = proportionZScore(25, 100, 0.05);
    expect(modest).toBeGreaterThan(0);
    expect(large).toBeGreaterThan(modest);
  });

  it("is negative when the observed rate falls below the reference", () => {
    expect(proportionZScore(1, 100, 0.1)).toBeLessThan(0);
  });

  it("stays finite when the reference rate is zero", () => {
    // A baseline of exactly 0 has no variance; the clamp must keep this defined.
    const z = proportionZScore(3, 50, 0);
    expect(Number.isFinite(z)).toBe(true);
    expect(z).toBeGreaterThan(0);
  });

  it("is damped by the continuity correction on small samples", () => {
    // Same proportion, different sample sizes: the larger sample is stronger
    // evidence and must produce the larger statistic.
    const small = proportionZScore(2, 10, 0.05);
    const large = proportionZScore(20, 100, 0.05);
    expect(large).toBeGreaterThan(small);
  });

  it("returns zero for an empty sample rather than dividing by zero", () => {
    expect(proportionZScore(0, 0, 0.05)).toBe(0);
  });
});

describe("EWMA", () => {
  it("adopts the first observation instead of blending it toward zero", () => {
    const state = updateEwma(initialEwmaState(), 420, 0.2);
    expect(state.mean).toBe(420);
    expect(state.variance).toBe(0);
    expect(state.count).toBe(1);
  });

  it("converges toward a stable series", () => {
    let state = initialEwmaState();
    for (let i = 0; i < 50; i += 1) state = updateEwma(state, 100, 0.2);

    expect(state.mean).toBeCloseTo(100, 6);
    expect(standardDeviation(state)).toBeLessThan(0.01);
  });

  it("tracks a shifted series without jumping to it", () => {
    let state = initialEwmaState();
    for (let i = 0; i < 30; i += 1) state = updateEwma(state, 100, 0.2);

    state = updateEwma(state, 200, 0.2);

    // One observation moves the mean by alpha * delta, not all the way.
    expect(state.mean).toBeCloseTo(120, 6);
    expect(standardDeviation(state)).toBeGreaterThan(0);
  });

  it("ignores non-finite observations", () => {
    const state = updateEwma({ mean: 10, variance: 1, count: 5 }, Number.NaN, 0.2);
    expect(state.mean).toBe(10);
    expect(state.count).toBe(5);
  });
});
