/**
 * Vocabulary shared across domains.
 *
 * These terms are mirrored in the frontend's `src/types/common.ts`. They live in
 * their own module so that scoring and signals can both use them without either
 * importing the other.
 */

export type Severity = "low" | "medium" | "high" | "critical";

export type HealthStatus = "normal" | "warning" | "critical" | "unknown";

export type CurrencyCode = "EUR" | "USD" | "GBP";

export interface Money {
  amount: number;
  currency: CurrencyCode;
}

/**
 * The epistemic status of a statement, carried in the type system so that a
 * projection can never be rendered as a fact by accident.
 *
 *   observed  — recorded from a source
 *   detected  — inferred by a detector from observed data
 *   projected — produced by a model about a state that has not occurred
 */
export type Assertion = "observed" | "detected" | "projected";

export interface TimeSeriesPoint {
  /** Epoch milliseconds. */
  t: number;
  value: number;
}

export const SEVERITY_RANK: Readonly<Record<Severity, number>> = Object.freeze({
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
});
