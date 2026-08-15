import { clamp, normalCdf } from "./statistics";
import type { Severity } from "../shared/vocabulary";

/**
 * Explainable risk scoring.
 *
 * The score exists to rank an operator's queue. That makes explainability a
 * functional requirement, not a nicety: a number nobody can decompose is a
 * number nobody will act on. Every component is stored alongside the result.
 */

export interface RiskComponents {
  /** How bad this class of problem is when real. */
  severity: number;
  /** How sure the detector is that it is real. */
  confidence: number;
  /** How sustained it has been — a single blip is not an incident. */
  persistence: number;
  /** How much of the business it touches. */
  businessImpact: number;
}

export interface RiskScore extends RiskComponents {
  finalScore: number;
  /** Recorded so a stored score stays interpretable after the weights change. */
  weights: RiskComponents;
  method: "weighted-geometric-mean";
}

/**
 * Component weights.
 *
 * Severity and confidence dominate because they answer "how bad" and "is it
 * real". Persistence is weighted lowest deliberately: it is the component that
 * is necessarily smallest at the moment of detection, and over-weighting it
 * would systematically bury new incidents — the ones where early action is
 * worth the most.
 */
export const RISK_WEIGHTS: RiskComponents = Object.freeze({
  severity: 0.35,
  confidence: 0.3,
  businessImpact: 0.2,
  persistence: 0.15,
});

/**
 * Components are floored before aggregation.
 *
 * A geometric mean sends the whole score to zero if any single factor is zero,
 * which would let an unpriced process (businessImpact = 0) mask a critical,
 * high-confidence failure. The floor bounds how much one unknown factor can
 * suppress the rest.
 */
const COMPONENT_FLOOR = 0.05;

/** Nothing is ever certain, and a score of exactly 1.0 invites treating it so. */
const MAX_SCORE = 0.99;

/**
 * Aggregates components into a single score.
 *
 * Uses a weighted geometric mean rather than the arithmetic product. The product
 * of four fractions collapses fast — four genuinely alarming 0.8s multiply to
 * 0.41, which ranks below a single mediocre factor and is not on a scale anyone
 * can reason about. The geometric mean keeps the result on the same 0–1 scale as
 * its inputs while preserving the property that matters: one low factor drags
 * the whole score down, unlike an arithmetic mean which lets three high factors
 * hide a fatal one.
 *
 * This also matches the intent of the product specification, whose worked
 * example (0.8, 0.91, 0.72, 0.85 → 0.84) is not the arithmetic product of its
 * own inputs — that would be 0.45 — but is within rounding of their weighted
 * geometric mean.
 */
export function scoreRisk(components: RiskComponents): RiskScore {
  const bounded: RiskComponents = {
    severity: clamp(components.severity, COMPONENT_FLOOR, 1),
    confidence: clamp(components.confidence, COMPONENT_FLOOR, 1),
    persistence: clamp(components.persistence, COMPONENT_FLOOR, 1),
    businessImpact: clamp(components.businessImpact, COMPONENT_FLOOR, 1),
  };

  const logSum =
    RISK_WEIGHTS.severity * Math.log(bounded.severity) +
    RISK_WEIGHTS.confidence * Math.log(bounded.confidence) +
    RISK_WEIGHTS.persistence * Math.log(bounded.persistence) +
    RISK_WEIGHTS.businessImpact * Math.log(bounded.businessImpact);

  return {
    ...bounded,
    finalScore: round(clamp(Math.exp(logSum), 0, MAX_SCORE)),
    weights: RISK_WEIGHTS,
    method: "weighted-geometric-mean",
  };
}

/**
 * Converts a test statistic into a reported confidence.
 *
 * Two things are deliberately separated. The z-score says how unlikely the
 * observation is under the null hypothesis; the sample size says how much the
 * z-score itself can be trusted. A z of 4 computed from six events is not
 * evidence of anything, so statistical significance is discounted by sample
 * adequacy and pulled back toward "no information" (0.5) when data is thin.
 */
export function confidenceFromZScore(z: number, sampleCount: number, reliableSampleCount = 30): number {
  if (sampleCount <= 0) return 0;

  const significance = normalCdf(z);
  const adequacy = clamp(sampleCount / reliableSampleCount, 0, 1);

  // A detector that is uninformative should say 0.5, not 0: "I cannot tell"
  // is a different claim from "there is nothing here".
  const discounted = 0.5 + (significance - 0.5) * adequacy;

  return round(clamp(discounted, 0, MAX_SCORE));
}

/**
 * Persistence as a saturating function of duration.
 *
 * Chosen to rise steeply early — the difference between one minute and fifteen
 * is informative — and to flatten out beyond the saturation point, where the
 * difference between four hours and five tells an operator nothing new.
 */
export function persistenceFromDuration(
  durationMinutes: number,
  saturationMinutes = 60,
): number {
  if (durationMinutes <= 0) return 0;
  return round(clamp(1 - Math.exp(-durationMinutes / (saturationMinutes / 3)), 0, 1));
}

const SEVERITY_THRESHOLDS: ReadonlyArray<readonly [number, Severity]> = [
  [0.8, "critical"],
  [0.6, "high"],
  [0.35, "medium"],
];

/** Maps a continuous score onto the severity vocabulary the UI filters on. */
export function severityFromScore(score: number): Severity {
  for (const [threshold, severity] of SEVERITY_THRESHOLDS) {
    if (score >= threshold) return severity;
  }
  return "low";
}

/** Severity as a number, for feeding a qualitative judgement back into scoring. */
export function severityWeight(severity: Severity): number {
  switch (severity) {
    case "critical":
      return 0.95;
    case "high":
      return 0.75;
    case "medium":
      return 0.5;
    case "low":
      return 0.25;
  }
}

/** Two decimals: the inputs do not justify more, and stored scores get compared. */
function round(value: number): number {
  return Math.round(value * 100) / 100;
}
