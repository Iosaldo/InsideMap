import {
  BASELINE_METRICS,
  createBaseline,
  foldObservation,
  type Baseline,
  type BaselineMetric,
} from "./baseline";
import {
  NO_CONDITION_HISTORY,
  type ConditionHistory,
  type Detector,
  type DetectorFinding,
  type DetectionWindow,
} from "./detector";
import {
  persistenceFromDuration,
  scoreRisk,
  severityWeight,
  type RiskScore,
} from "./scoring";
import type { ConditionRecord, IdGenerator } from "../../ports";
import type { CurrencyCode, Money } from "../shared/vocabulary";
import type { Evidence, Signal, SignalHypothesis } from "../signals/signal";

/**
 * The detection engine.
 *
 * Orchestrates detectors over one window and turns findings into signals. It
 * performs no I/O: everything it needs is passed in and everything it changes is
 * returned, so a full evaluation can be asserted against by constructing inputs
 * directly.
 *
 * Its main responsibility beyond running detectors is *continuity*. A problem
 * that lasts an hour is one signal an operator watches, not twelve identical
 * ones they have to dismiss, and that is decided here by fingerprint.
 */

export interface ImpactBasis {
  /**
   * Monetary cost of one failed operation, when the organization has configured
   * one. Null means the platform has no basis for a currency figure — in which
   * case it reports none rather than inventing one.
   */
  costPerFailedOperation: number | null;
  currency: CurrencyCode;
}

export interface EvaluationInput {
  window: DetectionWindow;
  baselines: Map<BaselineMetric, Baseline>;
  conditions: Map<string, ConditionRecord>;
  /** Signals already open for this scope, so ongoing conditions update in place. */
  openSignals: Signal[];
  recurrenceCounts: Map<string, number>;
  businessImpact: number;
  slaTargetMs: number | null;
  impactBasis: ImpactBasis;
  processName: string;
  now: number;
}

export interface EvaluationOutput {
  /** Signals to persist — new conditions and updates to ongoing ones. */
  signals: Signal[];
  /** Signals whose condition is no longer present. */
  resolvedSignals: Signal[];
  baselines: Baseline[];
  conditions: ConditionRecord[];
  /** Conditions that cleared; their streaks must be dropped. */
  clearedFingerprints: string[];
}

export class DetectionEngine {
  constructor(
    private readonly detectors: readonly Detector[],
    private readonly ids: IdGenerator,
  ) {}

  /**
   * Names of the registered detectors.
   *
   * Callers need these to know which condition fingerprints could exist for a
   * scope before any detector has fired — a sustain gate in progress has a
   * condition record but no signal to discover it from.
   */
  get detectorNames(): string[] {
    return this.detectors.map((detector) => detector.name);
  }

  evaluate(input: EvaluationInput): EvaluationOutput {
    const { window, now } = input;

    const results = this.detectors.map((detector) =>
      detector.evaluate(window, {
        baselines: input.baselines,
        businessImpact: input.businessImpact,
        slaTargetMs: input.slaTargetMs,
        history: (fingerprint) => toHistory(input.conditions.get(fingerprint), now),
        now,
      }),
    );

    const findings: DetectorFinding[] = [];
    const presentFingerprints = new Set<string>();

    for (const result of results) {
      if (result.kind === "none") continue;
      if (result.kind === "observed") {
        presentFingerprints.add(result.fingerprint);
        continue;
      }
      presentFingerprints.add(result.finding.fingerprint);
      findings.push(result.finding);
    }

    // Conditions are advanced before signals are built, so a finding's duration
    // includes the window that produced it rather than lagging one behind.
    const conditions = this.advanceConditions(input, presentFingerprints, now);

    const openByFingerprint = new Map(
      input.openSignals.map((signal) => [signal.fingerprint, signal]),
    );

    const signals = findings.map((finding) =>
      this.toSignal(finding, input, conditions.get(finding.fingerprint), openByFingerprint),
    );

    // A signal whose condition no longer appears has cleared. Resolving it is
    // what stops the console filling with problems that fixed themselves.
    const resolvedSignals = input.openSignals
      .filter((signal) => !presentFingerprints.has(signal.fingerprint))
      .map((signal) => ({ ...signal, state: "resolved" as const, lastSeenAt: signal.lastSeenAt }));

    const clearedFingerprints = [...input.conditions.keys()].filter(
      (fingerprint) => !presentFingerprints.has(fingerprint),
    );

    return {
      signals,
      resolvedSignals,
      baselines: this.updateBaselines(input, findings.length > 0),
      conditions: [...conditions.values()],
      clearedFingerprints,
    };
  }

  private advanceConditions(
    input: EvaluationInput,
    present: ReadonlySet<string>,
    now: number,
  ): Map<string, ConditionRecord> {
    const advanced = new Map<string, ConditionRecord>();

    for (const fingerprint of present) {
      const existing = input.conditions.get(fingerprint);
      advanced.set(fingerprint, {
        organizationId: input.window.organizationId,
        fingerprint,
        consecutiveHits: (existing?.consecutiveHits ?? 0) + 1,
        firstSeenAt: existing?.firstSeenAt ?? now,
        lastSeenAt: now,
      });
    }

    return advanced;
  }

  /**
   * Folds this window's observations into the baselines.
   *
   * Runs after detection, never before: a baseline updated first would already
   * contain the anomaly it is supposed to be the comparison for. When the window
   * produced a finding the update is damped, so an ongoing incident cannot
   * quietly redefine normal while it is still open.
   */
  private updateBaselines(input: EvaluationInput, anomalous: boolean): Baseline[] {
    const { window, now } = input;
    const observed: Partial<Record<BaselineMetric, number | null>> = {
      "error-rate": window.observations.eventCount > 0 ? window.observations.errorRate : null,
      "latency-p95": window.observations.latencyP95Ms,
      throughput: window.observations.throughputPerMinute,
    };

    const updated: Baseline[] = [];

    for (const metric of BASELINE_METRICS) {
      const value = observed[metric];
      if (value === null || value === undefined || !Number.isFinite(value)) continue;

      const baseline =
        input.baselines.get(metric) ??
        createBaseline(window.organizationId, window.scopeKey, metric, now);

      updated.push(foldObservation(baseline, value, now, { anomalous }));
    }

    return updated;
  }

  private toSignal(
    finding: DetectorFinding,
    input: EvaluationInput,
    condition: ConditionRecord | undefined,
    openByFingerprint: ReadonlyMap<string, Signal>,
  ): Signal {
    const { now } = input;
    const existing = openByFingerprint.get(finding.fingerprint);

    const firstSeenAt = condition?.firstSeenAt ?? existing?.detectedAt ?? now;
    const durationMinutes = Math.max(0, (now - firstSeenAt) / 60_000);

    const risk = this.score(finding, input, durationMinutes);

    const evidence: Evidence[] = finding.evidence.map((draft) => ({
      id: this.ids.generate("ev"),
      statement: draft.statement,
      measurement: draft.measurement,
      observedAt: draft.observedAt,
      source: draft.source,
      metric: draft.metric,
      value: draft.value,
      baseline: draft.baseline,
      deviation: draft.deviation,
    }));

    const hypotheses: SignalHypothesis[] = finding.hypotheses.map((draft) => ({
      id: this.ids.generate("hyp"),
      statement: draft.statement,
      likelihood: draft.likelihood,
      // Detectors reference evidence positionally; ids are resolved here so a
      // detector never has to know about identity generation.
      supportingEvidenceIds: draft.supportingEvidence
        .map((index) => evidence[index]?.id)
        .filter((id): id is string => id !== undefined),
      contradictingEvidenceIds: draft.contradictingEvidence
        .map((index) => evidence[index]?.id)
        .filter((id): id is string => id !== undefined),
      verificationStep: draft.verificationStep,
    }));

    return {
      // Identity, detection time and operator decisions survive an update:
      // acknowledging a signal must not be undone by the next evaluation.
      id: existing?.id ?? this.ids.generate("sig"),
      organizationId: input.window.organizationId,
      title: finding.title,
      category: finding.category,
      severity: finding.severity,
      state: existing?.state === "muted" ? "muted" : (existing?.state ?? "active"),
      confidence: finding.confidence,
      detectedAt: existing?.detectedAt ?? firstSeenAt,
      lastSeenAt: now,
      durationMinutes: Math.round(durationMinutes),
      processId: input.window.processId,
      processName: input.processName,
      summary: finding.summary,
      evidence,
      hypotheses,
      potentialImpact: this.estimateImpact(finding, input),
      impactStatement: finding.impactStatement,
      affectedDependencies: [],
      relatedEventIds: finding.relatedEventIds,
      relatedSignalIds: [...openByFingerprint.values()]
        .filter((signal) => signal.fingerprint !== finding.fingerprint)
        .map((signal) => signal.id),
      recommendationIds: existing?.recommendationIds ?? [],
      detector: finding.detector,
      recurrence: input.recurrenceCounts.get(finding.fingerprint) ?? 0,
      acknowledgedBy: existing?.acknowledgedBy,
      risk,
      fingerprint: finding.fingerprint,
    };
  }

  private score(
    finding: DetectorFinding,
    input: EvaluationInput,
    durationMinutes: number,
  ): RiskScore {
    return scoreRisk({
      severity: severityWeight(finding.severity),
      confidence: finding.confidence,
      persistence: persistenceFromDuration(durationMinutes),
      businessImpact: input.businessImpact,
    });
  }

  /**
   * Estimates monetary impact — but only when there is a basis for it.
   *
   * Without a configured cost per failed operation the platform has no honest
   * way to price an incident, so it reports zero and lets the operational
   * statement carry the meaning. Inventing a plausible-looking currency figure
   * would be the single most damaging thing this system could do to its own
   * credibility.
   */
  private estimateImpact(finding: DetectorFinding, input: EvaluationInput): Money {
    const { costPerFailedOperation, currency } = input.impactBasis;
    if (costPerFailedOperation === null || costPerFailedOperation <= 0) {
      return { amount: 0, currency };
    }

    const failuresThisWindow = input.window.observations.failureCount;
    const projectedHourlyFailures =
      input.window.observations.throughputPerMinute * input.window.observations.errorRate * 60;

    const affected =
      finding.category === "failure-risk"
        ? Math.max(failuresThisWindow, projectedHourlyFailures)
        : failuresThisWindow;

    return {
      amount: Math.round(affected * costPerFailedOperation * 100) / 100,
      currency,
    };
  }
}

function toHistory(record: ConditionRecord | undefined, now: number): ConditionHistory {
  if (!record) return NO_CONDITION_HISTORY;
  return {
    consecutiveHits: record.consecutiveHits,
    firstSeenAt: record.firstSeenAt,
    durationMinutes: Math.max(0, (now - record.firstSeenAt) / 60_000),
  };
}
