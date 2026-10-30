import type { EventOutcome, EventSeverity, NormalizedEvent } from "../canonical-event";

/**
 * The extension point for new integrations.
 *
 * Adding a source means writing one adapter and registering it. The ingestion
 * pipeline, the detectors and the storage layer are untouched, because they only
 * ever see `NormalizedEvent`.
 */

export interface RawEventInput {
  /** Parsed request body. Typed `unknown` because it is not ours. */
  readonly body: unknown;
  /** Lower-cased header names. Several providers carry identity in headers only. */
  readonly headers: Readonly<Record<string, string | undefined>>;
}

export interface SourceAdapter {
  /** Stable slug used in routing and in the idempotency key. */
  readonly source: string;
  normalize(input: RawEventInput): NormalizedEvent;
}

/** Raised when a body cannot be mapped. Carries a machine-readable reason. */
export class NormalizationError extends Error {
  constructor(
    message: string,
    readonly reason: string,
  ) {
    super(message);
    this.name = "NormalizationError";
  }
}

export class SourceAdapterRegistry {
  private readonly adapters = new Map<string, SourceAdapter>();

  constructor(adapters: readonly SourceAdapter[] = []) {
    for (const adapter of adapters) this.register(adapter);
  }

  register(adapter: SourceAdapter): void {
    const key = adapter.source.toLowerCase();
    if (this.adapters.has(key)) {
      throw new Error(`Duplicate source adapter registered for "${adapter.source}"`);
    }
    this.adapters.set(key, adapter);
  }

  /** Returns null rather than throwing so the caller decides the HTTP shape. */
  resolve(source: string): SourceAdapter | null {
    return this.adapters.get(source.trim().toLowerCase()) ?? null;
  }

  get sources(): string[] {
    return [...this.adapters.keys()].sort();
  }
}

/**
 * Maps provider status vocabulary onto the canonical outcome.
 *
 * Providers use a small, surprisingly consistent set of words for how something
 * ended. Centralising the mapping keeps a new adapter from inventing a fifth
 * spelling of "it broke" that no detector knows how to count.
 */
const OUTCOME_TOKENS: ReadonlyArray<readonly [RegExp, EventOutcome]> = [
  [/\b(timed?[-_ ]?out|timeout|deadline[-_ ]?exceeded)\b/i, "timeout"],
  [/\b(fail(ed|ure)?|error|errored|denied|declined|rejected|cancell?ed|abort(ed)?)\b/i, "failure"],
  [/\b(retry|retrying|retried|requeued|redelivered)\b/i, "retry"],
  [/\b(degraded|slow|throttled|rate[-_ ]?limited|partial|backpressure)\b/i, "degraded"],
  [/\b(success(ful)?|succeeded|completed|complete|ok|passed|created|updated|delivered)\b/i, "success"],
];

/**
 * Splits provider status tokens into words.
 *
 * Providers overwhelmingly write status in snake or dotted case —
 * `payment_failed`, `timed_out`, `check_run.completed`. A regex word boundary
 * is useless against those, because `_` is itself a word character, so
 * `\bfailed\b` does not match `payment_failed`. Separators are therefore
 * normalised to spaces before matching; without this the failure patterns miss
 * the single most common real-world spelling and quietly classify failures as
 * successes.
 */
function toWords(candidate: string): string {
  return candidate.replace(/[_\-.]+/g, " ");
}

/**
 * Infers an outcome from free-text status tokens, most specific first.
 *
 * Order matters: a timeout also satisfies the broader failure pattern, and it
 * carries different remediation than a hard failure, so it is tested first.
 */
export function inferOutcome(
  candidates: ReadonlyArray<string | null | undefined>,
  fallback: EventOutcome = "success",
): EventOutcome {
  const words = candidates
    .filter((candidate): candidate is string => Boolean(candidate))
    .map(toWords);

  for (const [pattern, outcome] of OUTCOME_TOKENS) {
    for (const candidate of words) {
      if (pattern.test(candidate)) return outcome;
    }
  }
  return fallback;
}

/** Severity follows from outcome; adapters may override when they know better. */
export function severityForOutcome(outcome: EventOutcome): EventSeverity {
  switch (outcome) {
    case "failure":
    case "timeout":
      return "error";
    case "degraded":
      return "warning";
    case "retry":
      return "notice";
    case "success":
    case "neutral":
      return "info";
  }
}

/** Convenience for adapters: fill the boilerplate, keep the mapping visible. */
export function buildNormalizedEvent(
  fields: Pick<NormalizedEvent, "sourceEventId" | "source" | "eventType" | "timestamp"> &
    Partial<NormalizedEvent>,
): NormalizedEvent {
  const outcome = fields.outcome ?? "success";
  return {
    entityType: null,
    entityId: null,
    correlationId: null,
    durationMs: null,
    message: "",
    payload: {},
    metadata: {},
    severity: severityForOutcome(outcome),
    ...fields,
    outcome,
  };
}
