import { LEVER_LIBRARY, SIMULATIONS, SIMULATION_BY_ID } from "@/mocks/simulations";
import { PROCESS_DETAILS, PROCESS_GRAPHS } from "@/mocks/processes";
import { REFERENCE_NOW } from "@/lib/constants";
import { clamp } from "@/lib/utils";
import type {
  ScenarioLever,
  SimulatedMetric,
  Simulation,
  SimulationNodeOutcome,
} from "@/types/simulation";
import { API_MODE, ApiError, notFound, notImplemented, request } from "./client";

/**
 * Simulations have no endpoint. The queueing model lives in this file, and
 * running it against a live estate would project from measurements the model has
 * not been given — so it refuses rather than mixing the two.
 */
function gap(): never {
  return notImplemented(
    "Simulations",
    "The simulation model has not been moved server-side.",
  );
}

export function listSimulations(): Promise<Simulation[]> {
  if (API_MODE === "http") gap();
  return request(() => [...SIMULATIONS].sort((a, b) => b.createdAt - a.createdAt));
}

export function getSimulation(id: string): Promise<Simulation> {
  if (API_MODE === "http") gap();
  return request(() => {
    const simulation = SIMULATION_BY_ID.get(id);
    if (!simulation) notFound("simulation");
    return simulation;
  });
}

export function getLeverLibrary(): Promise<ScenarioLever[]> {
  if (API_MODE === "http") gap();
  return request(() => LEVER_LIBRARY.map((lever) => ({ ...lever })));
}

export interface RunSimulationInput {
  name: string;
  processId: string;
  levers: ScenarioLever[];
  createdBy: string;
}

/**
 * A deliberately transparent queueing model rather than a black box.
 *
 * Latency responds to utilisation through a bounded M/M/1-style term, capacity
 * divides offered load, and structural levers apply fixed multipliers derived
 * from the measured contribution of the step they target. It is a model, and the
 * UI says so everywhere it renders the output.
 */
function computeOutcome(input: RunSimulationInput) {
  const detail = PROCESS_DETAILS[input.processId];
  const graph = PROCESS_GRAPHS[input.processId];
  if (!detail || !graph) notFound("process");

  /**
   * A simulation projects forward from a measured present. If the present was
   * never measured — a silent collector, a process with no reported durations —
   * there is nothing to project from, and substituting a plausible number would
   * produce a forecast with an uncertainty band around a value nobody observed.
   *
   * Refusing is the only honest option, and it is the same rule the rest of the
   * product follows: unknown is not zero.
   */
  if (detail.avgDurationMs === null) {
    throw new ApiError(
      "This process cannot be simulated",
      422,
      "unmeasurable_process",
      `${detail.name} has reported no operation durations in this window, so there is no measured baseline to project from.`,
    );
  }

  const baselineDurationMs = detail.avgDurationMs;
  const baselineSlaTargetMs = detail.slaTargetMs;

  const active = input.levers.filter((lever) => lever.enabled);
  const traffic = active.find((l) => l.kind === "traffic-multiplier")?.value ?? 1;
  const capacity = active.find((l) => l.kind === "capacity-change")?.value ?? 1;
  const asyncQueue = active.some((l) => l.kind === "async-queue");
  const removedStep = active.find((l) => l.kind === "remove-step")?.target;
  const disabledDependency = active.find((l) => l.kind === "disable-dependency")?.target;
  const slaTarget = active.find((l) => l.kind === "sla-target")?.value ?? detail.slaTargetMs ?? 0;
  const retries = active.find((l) => l.kind === "retry-policy")?.value ?? 3;

  // Utilisation drives the non-linearity: latency is flat until the system runs
  // out of headroom, then climbs sharply.
  const baseUtilisation = 0.58;
  const utilisation = clamp((baseUtilisation * traffic) / capacity, 0.05, 0.995);
  const queueingFactor = 1 / (1 - Math.min(utilisation, 0.97));
  const baseQueueingFactor = 1 / (1 - baseUtilisation);

  let latencyFactor = queueingFactor / baseQueueingFactor;
  if (asyncQueue) latencyFactor *= 0.74;
  if (removedStep) {
    const node = graph.nodes.find((n) => n.id === removedStep);
    const share = node ? node.data.latencyMs / Math.max(1, baselineDurationMs) : 0;
    latencyFactor *= 1 - clamp(share, 0, 0.6);
  }
  if (disabledDependency) {
    const dep = detail.dependencies.find((d) => d.name === disabledDependency);
    latencyFactor *= 1 - clamp((dep?.contributionPct ?? 0) / 100, 0, 0.5);
  }

  const simulatedLatency = Math.round(baselineDurationMs * latencyFactor);
  const simulatedThroughput = Math.round(detail.throughputPerMin * Math.min(traffic, capacity * 1.15));

  let errorRate = detail.errorRatePct * (1 + Math.max(0, utilisation - 0.8) * 9);
  if (disabledDependency) errorRate *= 1.6;
  if (retries === 0) errorRate *= 1.9;
  if (retries > 5) errorRate *= 0.92;

  const slaRisk = clamp(
    Math.round(((simulatedLatency / Math.max(1, slaTarget)) ** 3) * 12),
    0,
    100,
  );

  /**
   * Cost is mostly a function of provisioned capacity, with a usage-linked
   * component that follows traffic. A queue consumer is standing infrastructure,
   * so it adds a flat overhead rather than scaling with load.
   */
  const costFactor = (0.65 * capacity + 0.35 * traffic) * (asyncQueue ? 1.06 : 1);

  const metrics: SimulatedMetric[] = [
    {
      key: "latency",
      label: "Average duration",
      unit: "ms",
      baseline: baselineDurationMs,
      simulated: simulatedLatency,
      uncertainty: Math.round(simulatedLatency * 0.09),
      polarity: "lower-is-better",
    },
    {
      key: "throughput",
      label: "Throughput",
      unit: "per-minute",
      baseline: detail.throughputPerMin,
      simulated: simulatedThroughput,
      uncertainty: Math.round(simulatedThroughput * 0.05),
      polarity: "higher-is-better",
    },
    {
      key: "error",
      label: "Error probability",
      unit: "percent",
      baseline: detail.errorRatePct,
      simulated: Math.round(errorRate * 100) / 100,
      uncertainty: Math.round(errorRate * 0.22 * 100) / 100,
      polarity: "lower-is-better",
    },
    {
      key: "sla-risk",
      label: "SLA breach risk",
      unit: "percent",
      baseline: clamp(
        Math.round((baselineDurationMs / Math.max(1, baselineSlaTargetMs ?? 0)) ** 3 * 12),
        0,
        100,
      ),
      simulated: slaRisk,
      uncertainty: Math.max(2, Math.round(slaRisk * 0.15)),
      polarity: "lower-is-better",
    },
    {
      key: "cost",
      label: "Estimated run cost",
      unit: "currency",
      baseline: 1840,
      simulated: Math.round(1840 * costFactor),
      uncertainty: Math.round(1840 * costFactor * 0.08),
      polarity: "lower-is-better",
    },
    {
      key: "saturation",
      label: "Peak capacity utilisation",
      unit: "percent",
      baseline: Math.round(baseUtilisation * 100),
      simulated: Math.round(utilisation * 100),
      uncertainty: 5,
      polarity: "lower-is-better",
    },
  ];

  const nodeOutcomes: SimulationNodeOutcome[] = graph.nodes.map((node) => {
    const share = node.data.latencyMs / Math.max(1, baselineDurationMs);
    const nodeFactor = latencyFactor * (share > 0.25 ? 1.25 : 0.95);
    const saturation = clamp(Math.round(utilisation * 100 * (share > 0.25 ? 1.3 : 0.8)), 2, 100);
    return {
      nodeId: node.id,
      label: node.data.label,
      baselineLatencyMs: node.data.latencyMs,
      simulatedLatencyMs: node.id === removedStep ? 0 : Math.round(node.data.latencyMs * nodeFactor),
      saturationPct: node.id === removedStep ? 0 : saturation,
      becomesBottleneck: node.id !== removedStep && saturation > 85,
    };
  });

  const latencyDelta = (simulatedLatency - detail.avgDurationMs) / detail.avgDurationMs;
  const bottlenecks = nodeOutcomes.filter((node) => node.becomesBottleneck);

  /**
   * A verdict is only "unfavourable" when something actually breaks — a step
   * saturates, or SLA risk becomes material. Latency moving on its own is a
   * trade-off to weigh, not a failure, and labelling it as one would train
   * operators to ignore the verdict.
   */
  const verdictLevel: Simulation["verdictLevel"] =
    latencyDelta < -0.08 && slaRisk < 25
      ? "favourable"
      : bottlenecks.length > 0 || slaRisk > 45
        ? "unfavourable"
        : "mixed";

  const costDelta = Math.round((costFactor - 1) * 100);

  const verdict =
    verdictLevel === "favourable"
      ? `Under the modelled conditions, duration falls ${Math.abs(Math.round(latencyDelta * 100))}% and SLA breach risk settles near ${slaRisk}%. The change looks worth pursuing, subject to the assumptions below.`
      : verdictLevel === "unfavourable"
        ? bottlenecks.length > 0
          ? `Utilisation reaches ${Math.round(utilisation * 100)}% and ${bottlenecks.length === 1 ? `${bottlenecks[0].label} becomes` : `${bottlenecks.length} steps become`} a binding constraint. Beyond this point additional load produces queueing rather than throughput.`
          : `SLA breach risk reaches ${slaRisk}% at ${Math.round(utilisation * 100)}% utilisation. The configuration is inside its capacity, but not inside its commitments.`
        : `Duration moves ${Math.round(latencyDelta * 100)}% and cost by roughly ${costDelta > 0 ? "+" : ""}${costDelta}%, with no step saturating and SLA risk at ${slaRisk}%. Whether that trade is worth making is a business decision, not a modelling one.`;

  return { detail, metrics, nodeOutcomes, verdict, verdictLevel, latencyFactor, utilisation };
}

export function runSimulation(input: RunSimulationInput): Promise<Simulation> {
  if (API_MODE === "http") gap();
  return request(
    () => {
      const { detail, metrics, nodeOutcomes, verdict, verdictLevel, latencyFactor } =
        computeOutcome(input);

      const baselineSeries = detail.latencySeries.slice(-40);
      const simulatedSeries = baselineSeries.map((point) => ({
        t: point.t,
        value: Math.round(point.value * latencyFactor),
      }));

      const simulation: Simulation = {
        id: `sim_run_${REFERENCE_NOW}_${Math.round(latencyFactor * 1000)}`,
        name: input.name || `Scenario · ${detail.name}`,
        description: "Ad-hoc scenario created in the simulator.",
        processId: detail.id,
        processName: detail.name,
        status: "complete",
        createdAt: REFERENCE_NOW,
        completedAt: REFERENCE_NOW + 92_000,
        createdBy: input.createdBy,
        runtimeSeconds: 92,
        levers: input.levers.filter((lever) => lever.enabled),
        metrics,
        nodeOutcomes,
        baselineSeries,
        simulatedSeries,
        verdict,
        verdictLevel,
        confidence: 0.82,
        assumptions: [
          "Arrival rate follows the distribution observed over the selected window.",
          "Dependency latency stays at its current level; third-party behaviour is not forecast.",
          "No concurrent deployment or schema change occurs during the modelled window.",
          "Capacity changes take effect immediately, with no warm-up period.",
        ],
      };

      SIMULATIONS.unshift(simulation);
      SIMULATION_BY_ID.set(simulation.id, simulation);
      return simulation;
    },
    { latencyFactor: 6 },
  );
}

/** Live preview used while the operator drags a lever, before committing a run. */
export function previewSimulation(input: RunSimulationInput) {
  if (API_MODE === "http") gap();
  const { metrics, nodeOutcomes, verdict, verdictLevel } = computeOutcome(input);
  return { metrics, nodeOutcomes, verdict, verdictLevel };
}
