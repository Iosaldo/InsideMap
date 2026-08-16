import { isFailureOutcome, type CanonicalEvent } from "../events/canonical-event";
import { computeObservations, type DetectionWindow } from "./detector";
import { quantile } from "./statistics";

/**
 * Builds a detection window from raw events.
 *
 * Single construction path so that the aggregates a detector sees in a test are
 * computed by exactly the same code as in production — a window assembled by
 * hand in a test is the easiest place for the two to drift apart.
 */
export function buildDetectionWindow(params: {
  organizationId: string;
  scopeKey: string;
  scopeLabel: string;
  processId: string | null;
  events: readonly CanonicalEvent[];
  windowStartMs: number;
  windowEndMs: number;
}): DetectionWindow {
  const events = [...params.events].sort((a, b) => a.timestamp - b.timestamp);

  return {
    organizationId: params.organizationId,
    scopeKey: params.scopeKey,
    scopeLabel: params.scopeLabel,
    processId: params.processId,
    events,
    windowStartMs: params.windowStartMs,
    windowEndMs: params.windowEndMs,
    observations: computeObservations(
      events,
      params.windowStartMs,
      params.windowEndMs,
      (event) => isFailureOutcome(event.outcome),
      quantile,
    ),
  };
}
