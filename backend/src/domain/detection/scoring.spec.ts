import { describe, expect, it } from "vitest";

import {
  confidenceFromZScore,
  persistenceFromDuration,
  scoreRisk,
  severityFromScore,
} from "./scoring";

describe("scoreRisk", () => {
  it("reproduces the worked example from the product specification", () => {
    // The spec gives severity 0.8, confidence 0.91, persistence 0.72,
    // businessImpact 0.85 → 0.84. That is not the arithmetic product of those
    // numbers (0.45); it is their weighted geometric mean, which is what this
    // implementation computes.
    const score = scoreRisk({
      severity: 0.8,
      confidence: 0.91,
      persistence: 0.72,
      businessImpact: 0.85,
    });

    expect(score.finalScore).toBeGreaterThan(0.8);
    expect(score.finalScore).toBeLessThan(0.87);
  });

  it("stays on the same scale as its inputs", () => {
    // Four identical factors must aggregate to that factor, which is the
    // property the arithmetic product fails.
    const score = scoreRisk({
      severity: 0.8,
      confidence: 0.8,
      persistence: 0.8,
      businessImpact: 0.8,
    });
    expect(score.finalScore).toBeCloseTo(0.8, 2);
  });

  it("lets one weak factor drag the aggregate down", () => {
    const strong = scoreRisk({
      severity: 0.9,
      confidence: 0.9,
      persistence: 0.9,
      businessImpact: 0.9,
    });
    const oneWeak = scoreRisk({
      severity: 0.9,
      confidence: 0.1,
      persistence: 0.9,
      businessImpact: 0.9,
    });

    expect(oneWeak.finalScore).toBeLessThan(strong.finalScore * 0.75);
  });

  it("does not collapse to zero when a single component is unknown", () => {
    // An unpriced process (businessImpact 0) must not hide a critical,
    // high-confidence failure entirely.
    const score = scoreRisk({
      severity: 0.95,
      confidence: 0.95,
      persistence: 0.8,
      businessImpact: 0,
    });

    expect(score.finalScore).toBeGreaterThan(0.3);
  });

  it("never reports absolute certainty", () => {
    const score = scoreRisk({
      severity: 1,
      confidence: 1,
      persistence: 1,
      businessImpact: 1,
    });
    expect(score.finalScore).toBeLessThan(1);
  });

  it("retains the components and weights that produced the score", () => {
    const score = scoreRisk({
      severity: 0.7,
      confidence: 0.6,
      persistence: 0.5,
      businessImpact: 0.4,
    });

    expect(score.severity).toBe(0.7);
    expect(score.confidence).toBe(0.6);
    expect(score.method).toBe("weighted-geometric-mean");
    // Weights must sum to 1 or the geometric mean leaves the [0,1] scale.
    const total =
      score.weights.severity +
      score.weights.confidence +
      score.weights.persistence +
      score.weights.businessImpact;
    expect(total).toBeCloseTo(1, 6);
  });
});

describe("confidenceFromZScore", () => {
  it("discounts a strong statistic computed from few samples", () => {
    const thin = confidenceFromZScore(4, 5);
    const ample = confidenceFromZScore(4, 200);

    expect(thin).toBeLessThan(ample);
    // Six observations cannot justify near-certainty however extreme the z.
    expect(thin).toBeLessThan(0.65);
  });

  it("approaches but never reaches certainty", () => {
    expect(confidenceFromZScore(6, 1000)).toBeLessThan(1);
    expect(confidenceFromZScore(6, 1000)).toBeGreaterThan(0.95);
  });

  it("reports 'no information' rather than 'nothing here' at z = 0", () => {
    expect(confidenceFromZScore(0, 100)).toBeCloseTo(0.5, 2);
  });

  it("returns zero when there are no samples at all", () => {
    expect(confidenceFromZScore(3, 0)).toBe(0);
  });
});

describe("persistenceFromDuration", () => {
  it("rises steeply early and saturates later", () => {
    expect(persistenceFromDuration(0)).toBe(0);

    const oneMinute = persistenceFromDuration(1);
    const fifteen = persistenceFromDuration(15);
    const fourHours = persistenceFromDuration(240);

    expect(oneMinute).toBeLessThan(fifteen);
    expect(fifteen).toBeLessThan(fourHours);
    // Beyond saturation, more time adds almost nothing.
    expect(fourHours - persistenceFromDuration(300)).toBeLessThan(0.02);
    expect(fourHours).toBeLessThanOrEqual(1);
  });
});

describe("severityFromScore", () => {
  it("maps scores onto the severity vocabulary the UI filters on", () => {
    expect(severityFromScore(0.95)).toBe("critical");
    expect(severityFromScore(0.65)).toBe("high");
    expect(severityFromScore(0.4)).toBe("medium");
    expect(severityFromScore(0.1)).toBe("low");
  });
});
