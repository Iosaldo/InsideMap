import { Inject, Injectable } from "@nestjs/common";

import { AppError } from "../../common/errors/app-error";
import {
  assumptionsFor,
  canProject,
  confidenceFor,
  project,
  verdictFor,
  type Baseline,
  type Scenario,
} from "../../domain/simulation/queueing";
import { EntitlementsService } from "../entitlements/entitlements.service";
import {
  CLOCK,
  EVENT_REPOSITORY,
  ID_GENERATOR,
  PROCESS_REPOSITORY,
  SIMULATION_REPOSITORY,
  USER_REPOSITORY,
  type Clock,
  type EventRepository,
  type IdGenerator,
  type ProcessRecord,
  type ProcessRepository,
  type ScenarioLeverRecord,
  type SimulationRecord,
  type SimulationRepository,
  type UserRepository,
} from "../../ports";

/**
 * Simulations: what the model expects, given what was observed.
 *
 * Two rules govern everything here.
 *
 * The first is that a simulation is only ever as good as the baseline behind it,
 * so a process with no observed events cannot be simulated. The run fails with a
 * stated reason rather than producing a smooth curve out of defaults — a
 * plausible-looking result built from nothing is the most dangerous output this
 * module could produce, because it is indistinguishable from a real one.
 *
 * The second is that every number leaving here is labelled a projection, carries
 * a band, and travels with its assumptions.
 */

/** Window the baseline is measured over. */
const WINDOW_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const SAMPLE_LIMIT = 1_000;

export interface ScenarioInput {
  processId: string;
  name?: string;
  description?: string;
  trafficMultiplier?: number;
  capacityMultiplier?: number;
  latencyReductionMs?: number;
}

export interface RunContext {
  organizationId: string;
  actorUserId: string;
}

/**
 * The levers the model actually implements.
 *
 * The schema's enum lists seven kinds; three are offered. Presenting a lever the
 * model ignores would be worse than omitting it — an operator would move it,
 * watch nothing change, and reasonably conclude the change is safe. The others
 * appear when the model can act on them.
 */
export const LEVER_LIBRARY: readonly ScenarioLeverRecord[] = Object.freeze([
  {
    id: "lever_traffic",
    kind: "traffic-multiplier" as const,
    label: "Traffic",
    description: "Scales arrival rate against today's observed volume. 2× is twice today's traffic.",
    value: 1,
    minValue: 0.25,
    maxValue: 5,
    step: 0.25,
    unit: "ratio",
    target: null,
    enabled: true,
  },
  {
    id: "lever_capacity",
    kind: "capacity-change" as const,
    label: "Capacity",
    description: "Scales service capacity. Assumes linear scaling with no coordination overhead.",
    value: 1,
    minValue: 0.5,
    maxValue: 4,
    step: 0.25,
    unit: "ratio",
    target: null,
    enabled: true,
  },
  {
    id: "lever_latency",
    kind: "remove-step" as const,
    label: "Latency removed",
    description:
      "Milliseconds taken out of the synchronous path, e.g. by making a call asynchronous.",
    value: 0,
    minValue: 0,
    maxValue: 2_000,
    step: 10,
    unit: "ms",
    target: null,
    enabled: true,
  },
]);

export interface ProjectionResult {
  metrics: SimulationRecord["metrics"];
  nodeOutcomes: SimulationRecord["nodeOutcomes"];
  baselineSeries: SimulationRecord["baselineSeries"];
  simulatedSeries: SimulationRecord["simulatedSeries"];
  verdict: string;
  verdictLevel: "favourable" | "mixed" | "unfavourable";
  confidence: number;
  assumptions: string[];
}

@Injectable()
export class SimulationsService {
  constructor(
    @Inject(SIMULATION_REPOSITORY) private readonly simulations: SimulationRepository,
    @Inject(PROCESS_REPOSITORY) private readonly processes: ProcessRepository,
    @Inject(EVENT_REPOSITORY) private readonly events: EventRepository,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    private readonly entitlements: EntitlementsService,
  ) {}

  levers(): readonly ScenarioLeverRecord[] {
    return LEVER_LIBRARY;
  }

  async list(organizationId: string, limit = 50): Promise<SimulationRecord[]> {
    return this.simulations.list(organizationId, limit);
  }

  async find(organizationId: string, id: string): Promise<SimulationRecord> {
    const simulation = await this.simulations.find(organizationId, id);
    if (!simulation) throw AppError.notFound("simulation");
    return simulation;
  }

  /**
   * Computes without persisting, for the console's live scenario editor.
   *
   * Refuses rather than returning an empty or defaulted result. A preview is the
   * screen where an operator forms an intuition about the system, so a smooth
   * curve drawn from nothing is exactly where a false intuition would be formed.
   */
  async preview(organizationId: string, input: ScenarioInput): Promise<ProjectionResult> {
    const { process, baseline } = await this.baselineFor(organizationId, input.processId);
    const refusal = canProject(baseline);

    if (!refusal.canProject) {
      throw AppError.invalidPayload("Not enough observed data to project from", refusal.detail);
    }

    return this.compute(baseline!, toScenario(input), process);
  }

  /**
   * Runs and stores.
   *
   * A refusal is stored too, as a `failed` row carrying its reason. A run that
   * could not be made is a fact about the process worth keeping — it is the
   * answer to "why is there no simulation for this?" — and discarding it would
   * make the refusal look like a bug in the console.
   */
  async run(context: RunContext, input: ScenarioInput): Promise<SimulationRecord> {
    await this.entitlements.assertSimulationAvailable(context.organizationId);
    const startedAt = this.clock.now();
    const actor = await this.users.findById(context.actorUserId);
    const scenario = toScenario(input);

    const { process, baseline } = await this.baselineFor(context.organizationId, input.processId);
    const refusal = canProject(baseline);

    const common = {
      id: this.ids.generate("sim"),
      organizationId: context.organizationId,
      processConfigId: process.id,
      processName: process.displayName,
      name: input.name?.trim() || `${process.displayName} scenario`,
      description: input.description?.trim() ?? null,
      createdByUserId: context.actorUserId,
      createdByName: actor?.name ?? "unknown",
      levers: leversFor(scenario),
      linkedRecommendationId: null,
      createdAt: startedAt,
    };

    if (!refusal.canProject) {
      return this.simulations.create({
        ...common,
        status: "failed",
        completedAt: this.clock.now(),
        runtimeSeconds: (this.clock.now() - startedAt) / 1000,
        metrics: [],
        nodeOutcomes: [],
        baselineSeries: [],
        simulatedSeries: [],
        verdict: null,
        verdictLevel: null,
        confidence: null,
        assumptions: [],
        failureReason: refusal.detail,
      });
    }

    const result = this.compute(baseline!, scenario, process);
    const completedAt = this.clock.now();

    return this.simulations.create({
      ...common,
      status: "complete",
      completedAt,
      runtimeSeconds: (completedAt - startedAt) / 1000,
      metrics: result.metrics,
      nodeOutcomes: result.nodeOutcomes,
      baselineSeries: result.baselineSeries,
      simulatedSeries: result.simulatedSeries,
      verdict: result.verdict,
      verdictLevel: result.verdictLevel,
      confidence: result.confidence,
      assumptions: result.assumptions,
      failureReason: null,
    });
  }

  /**
   * Turns observed events into the two numbers the model needs.
   *
   * Returns a null baseline rather than a zeroed one when nothing was observed,
   * so the caller has to decide what to do about it instead of silently
   * projecting from zeros.
   */
  private async baselineFor(
    organizationId: string,
    processId: string,
  ): Promise<{ process: ProcessRecord; baseline: Baseline | null }> {
    const process = await this.processes.find(organizationId, processId);
    if (!process) throw AppError.notFound("process");

    const now = this.clock.now();
    const page = await this.events.list({
      organizationId,
      processId: processIdOf(process),
      from: now - WINDOW_MS,
      to: now,
      limit: SAMPLE_LIMIT,
    });

    // Only events whose source reported a duration can inform a service time.
    const durations = page.items
      .map((event) => event.durationMs)
      .filter((duration): duration is number => duration !== null);

    if (durations.length === 0) return { process, baseline: null };

    const mean = durations.reduce((sum, value) => sum + value, 0) / durations.length;

    return {
      process,
      baseline: {
        arrivalRatePerSecond: page.items.length / (WINDOW_MS / 1000),
        serviceTimeMs: mean,
        sampleSize: durations.length,
        serviceTimeStdDevMs: standardDeviation(durations, mean),
      },
    };
  }

  private compute(baseline: Baseline, scenario: Scenario, process: ProcessRecord): ProjectionResult {
    const observed = project(baseline, { trafficMultiplier: 1, capacityMultiplier: 1, latencyReductionMs: 0 });
    const projected = project(baseline, scenario);

    // The baseline's own response time is a modelled figure too — it is what
    // M/M/1 says about today — so the comparison is like-for-like rather than
    // model-against-measurement.
    const baselineResponseMs = observed.responseTimeMs ?? baseline.serviceTimeMs;
    const { verdict, level } = verdictFor(projected, baselineResponseMs);

    return {
      metrics: [
        {
          key: "response-time",
          label: "Mean response time",
          unit: "ms",
          baseline: round(baselineResponseMs),
          // An unstable queue has no finite response time. The baseline is
          // repeated so the row still renders, and the band is what carries the
          // "this is not a number you can rely on" signal.
          simulated: round(projected.responseTimeMs ?? baselineResponseMs),
          uncertainty: round(projected.uncertaintyMs ?? baselineResponseMs),
          polarity: "lower-is-better",
        },
        {
          key: "utilisation",
          label: "Utilisation",
          unit: "percent",
          baseline: round(observed.utilisation * 100),
          simulated: round(projected.utilisation * 100),
          // Utilisation follows directly from the arrival and service rates, so
          // its band is the sampling error alone, not the amplified one.
          uncertainty: round(projected.utilisation * 100 * 0.1),
          polarity: "lower-is-better",
        },
        {
          key: "throughput",
          label: "Throughput",
          unit: "per-minute",
          // Three decimals, not one: a process handling a few events an hour has
          // a per-minute rate below 0.05, and rounding to one decimal would
          // report it as zero throughput — a measurement that is simply false.
          baseline: round(baseline.arrivalRatePerSecond * 60, 3),
          simulated: round(baseline.arrivalRatePerSecond * scenario.trafficMultiplier * 60, 3),
          // The scenario states the traffic; it is an input, not a projection.
          uncertainty: 0,
          polarity: "higher-is-better",
        },
      ],
      nodeOutcomes: [
        {
          nodeKey: process.slug,
          label: process.displayName,
          baselineLatencyMs: round(baselineResponseMs),
          simulatedLatencyMs: round(projected.responseTimeMs ?? baselineResponseMs),
          saturation: round(projected.utilisation, 3),
          becomesBottleneck: projected.unstable || projected.utilisation > 0.8,
        },
      ],
      baselineSeries: flatSeries(baselineResponseMs),
      simulatedSeries: flatSeries(projected.responseTimeMs ?? baselineResponseMs),
      verdict,
      verdictLevel: level,
      confidence: confidenceFor(baseline, scenario, projected),
      assumptions: assumptionsFor(baseline, scenario),
    };
  }
}

function toScenario(input: ScenarioInput): Scenario {
  return {
    trafficMultiplier: input.trafficMultiplier ?? 1,
    capacityMultiplier: input.capacityMultiplier ?? 1,
    latencyReductionMs: input.latencyReductionMs ?? 0,
  };
}

/** The lever positions that produced a result, stored with it. */
function leversFor(scenario: Scenario): ScenarioLeverRecord[] {
  const values: Record<string, number> = {
    lever_traffic: scenario.trafficMultiplier,
    lever_capacity: scenario.capacityMultiplier,
    lever_latency: scenario.latencyReductionMs,
  };

  return LEVER_LIBRARY.map((lever) => ({ ...lever, value: values[lever.id] ?? lever.value }));
}

/**
 * A flat series at the modelled steady-state value.
 *
 * M/M/1 describes a system in equilibrium, not a trajectory through time. The
 * line is flat because the model genuinely has nothing to say about how the
 * system gets there; drawing a curve would be decoration invented to fill a
 * chart.
 */
function flatSeries(value: number): Array<{ t: number; value: number }> {
  const now = Date.now();
  return Array.from({ length: 12 }, (_, index) => ({
    t: now - (11 - index) * HOUR_MS,
    value: round(value),
  }));
}

function processIdOf(process: ProcessRecord): string {
  return process.scopeKey.startsWith("process:")
    ? process.scopeKey.slice("process:".length)
    : process.scopeKey;
}

function standardDeviation(values: readonly number[], mean: number): number {
  if (values.length < 2) return 0;
  const variance =
    values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance);
}

function round(value: number, decimals = 1): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}
