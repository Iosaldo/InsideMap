import { REFERENCE_NOW } from "@/lib/constants";
import type { ScenarioLever, Simulation } from "@/types/simulation";
import { PROCESS_GRAPHS } from "./processes";
import { buildSeries, createRandom, roundSeries } from "./random";

const HOUR = 3_600_000;

function seriesPair(seed: number, base: number, delta: number) {
  const a = createRandom(seed);
  const b = createRandom(seed + 1);
  return {
    baselineSeries: roundSeries(
      buildSeries({ rng: a, points: 40, endsAt: REFERENCE_NOW, intervalMs: 300_000, base, volatility: 0.04 }),
      0,
    ),
    simulatedSeries: roundSeries(
      buildSeries({
        rng: b,
        points: 40,
        endsAt: REFERENCE_NOW,
        intervalMs: 300_000,
        base: base * (1 + delta),
        volatility: 0.04,
      }),
      0,
    ),
  };
}

/** Reusable lever definitions — the same set the scenario builder offers. */
export const LEVER_LIBRARY: ScenarioLever[] = [
  {
    id: "lever_traffic",
    kind: "traffic-multiplier",
    label: "Traffic multiplier",
    description: "Scale inbound volume across every entry point of the process.",
    value: 1,
    min: 0.5,
    max: 4,
    step: 0.1,
    unit: "ratio",
    enabled: false,
  },
  {
    id: "lever_capacity",
    kind: "capacity-change",
    label: "Processing capacity",
    description: "Change worker or replica count for the executing steps.",
    value: 1,
    min: 0.5,
    max: 5,
    step: 0.1,
    unit: "ratio",
    enabled: false,
  },
  {
    id: "lever_disable_dep",
    kind: "disable-dependency",
    label: "Disable dependency",
    description: "Simulate a dependency becoming unavailable for the whole window.",
    enabled: false,
  },
  {
    id: "lever_sla",
    kind: "sla-target",
    label: "SLA target",
    description: "Change the target the process is measured against.",
    value: 800,
    min: 200,
    max: 5000,
    step: 50,
    unit: "ms",
    enabled: false,
  },
  {
    id: "lever_remove_step",
    kind: "remove-step",
    label: "Remove process step",
    description: "Model the process without a given step in the path.",
    enabled: false,
  },
  {
    id: "lever_async",
    kind: "async-queue",
    label: "Add asynchronous queue",
    description: "Move a synchronous hand-off behind a durable queue.",
    enabled: false,
  },
  {
    id: "lever_retry",
    kind: "retry-policy",
    label: "Retry attempts",
    description: "Maximum retry attempts before a run is marked failed.",
    value: 3,
    min: 0,
    max: 10,
    step: 1,
    unit: "count",
    enabled: false,
  },
];

function outcomes(processId: string, factor: number, bottleneckIds: string[]) {
  const graph = PROCESS_GRAPHS[processId];
  if (!graph) return [];
  return graph.nodes.map((node) => {
    const isBottleneck = bottleneckIds.includes(node.id);
    const nodeFactor = isBottleneck ? factor * 1.9 : factor;
    return {
      nodeId: node.id,
      label: node.data.label,
      baselineLatencyMs: node.data.latencyMs,
      simulatedLatencyMs: Math.round(node.data.latencyMs * nodeFactor),
      saturationPct: Math.min(100, Math.round((isBottleneck ? 92 : 48) * Math.max(1, factor))),
      becomesBottleneck: isBottleneck && factor > 1.05,
    };
  });
}

export const SIMULATIONS: Simulation[] = [
  {
    id: "sim_async_queue",
    name: "Asynchronous ledger writes for invoicing",
    description:
      "Models the invoicing path publishing ledger entries to a queue instead of writing synchronously inside the render loop.",
    processId: "proc_payment_processing",
    processName: "Payment Processing",
    status: "complete",
    createdAt: REFERENCE_NOW - 2 * HOUR,
    completedAt: REFERENCE_NOW - 2 * HOUR + 214_000,
    createdBy: "daniel.okoye@acme.com",
    runtimeSeconds: 214,
    levers: [
      { ...LEVER_LIBRARY[5], enabled: true, target: "p_ledger" },
      { ...LEVER_LIBRARY[0], enabled: true, value: 1 },
    ],
    metrics: [
      { key: "latency", label: "Authorisation latency", unit: "ms", baseline: 517, simulated: 392, uncertainty: 41, polarity: "lower-is-better" },
      { key: "throughput", label: "Throughput", unit: "per-minute", baseline: 1240, simulated: 1298, uncertainty: 46, polarity: "higher-is-better" },
      { key: "error", label: "Error probability", unit: "percent", baseline: 1.8, simulated: 1.1, uncertainty: 0.3, polarity: "lower-is-better" },
      { key: "sla-risk", label: "SLA breach risk", unit: "percent", baseline: 34, simulated: 8, uncertainty: 4, polarity: "lower-is-better" },
      { key: "cost", label: "Estimated run cost", unit: "currency", baseline: 1840, simulated: 1910, uncertainty: 120, polarity: "lower-is-better" },
      { key: "saturation", label: "Peak capacity utilisation", unit: "percent", baseline: 87, simulated: 61, uncertainty: 6, polarity: "lower-is-better" },
    ],
    nodeOutcomes: outcomes("proc_payment_processing", 0.76, ["p_ledger"]),
    ...seriesPair(31_001, 517, -0.24),
    verdict:
      "Under the modelled conditions the change removes the ledger step as the binding constraint and returns authorisation latency to its pre-incident range. Run cost rises slightly because the queue consumer is additional infrastructure.",
    verdictLevel: "favourable",
    confidence: 0.89,
    assumptions: [
      "Arrival rate stays within the band observed over the last 14 days.",
      "The queue consumer commits in batches of 500 or every 250ms, whichever is first.",
      "No concurrent schema change is applied to the ledger relation during the window.",
      "Acquirer round-trip time remains at its current level; the model does not forecast third-party behaviour.",
    ],
    linkedRecommendationId: "rec_async_invoice_queue",
  },
  {
    id: "sim_render_capacity",
    name: "Render worker autoscaling at billing peak",
    description: "Models queue-depth-driven autoscaling of invoice render workers between 8 and 48 replicas.",
    processId: "proc_invoice_generation",
    processName: "Invoice Generation",
    status: "complete",
    createdAt: REFERENCE_NOW - 21 * HOUR,
    completedAt: REFERENCE_NOW - 21 * HOUR + 168_000,
    createdBy: "hannah.weiss@acme.com",
    runtimeSeconds: 168,
    levers: [
      { ...LEVER_LIBRARY[1], enabled: true, value: 3.2 },
      { ...LEVER_LIBRARY[0], enabled: true, value: 1.4 },
    ],
    metrics: [
      { key: "latency", label: "End-to-end duration", unit: "ms", baseline: 2260, simulated: 1380, uncertainty: 210, polarity: "lower-is-better" },
      { key: "throughput", label: "Throughput", unit: "per-minute", baseline: 176, simulated: 412, uncertainty: 38, polarity: "higher-is-better" },
      { key: "error", label: "Error probability", unit: "percent", baseline: 1.2, simulated: 1.3, uncertainty: 0.2, polarity: "lower-is-better" },
      { key: "sla-risk", label: "SLA breach risk", unit: "percent", baseline: 41, simulated: 6, uncertainty: 3, polarity: "lower-is-better" },
      { key: "cost", label: "Estimated run cost", unit: "currency", baseline: 620, simulated: 1240, uncertainty: 90, polarity: "lower-is-better" },
      { key: "saturation", label: "Peak capacity utilisation", unit: "percent", baseline: 98, simulated: 64, uncertainty: 5, polarity: "lower-is-better" },
    ],
    nodeOutcomes: outcomes("proc_invoice_generation", 0.61, ["i_render"]),
    ...seriesPair(31_101, 2260, -0.39),
    verdict:
      "Scaling clears the backlog inside the billing window and roughly doubles infrastructure cost for the duration of the peak. The trade is favourable if the deferred-revenue estimate is accurate.",
    verdictLevel: "favourable",
    confidence: 0.86,
    assumptions: [
      "Per-render duration stays at its current 768ms mean as concurrency rises.",
      "The billing database absorbs 3.2× read concurrency without additional latency.",
      "Scale-out completes within 30 seconds of the depth threshold being crossed.",
    ],
    linkedRecommendationId: "rec_render_autoscale",
  },
  {
    id: "sim_traffic_surge",
    name: "Black Friday traffic profile · +180%",
    description:
      "Applies the previous peak-season arrival profile to the current topology to find the first constraint that binds.",
    processId: "proc_order_fulfillment",
    processName: "Order Fulfillment",
    status: "complete",
    createdAt: REFERENCE_NOW - 74 * HOUR,
    completedAt: REFERENCE_NOW - 74 * HOUR + 402_000,
    createdBy: "marta.ribeiro@acme.com",
    runtimeSeconds: 402,
    levers: [{ ...LEVER_LIBRARY[0], enabled: true, value: 2.8 }],
    metrics: [
      { key: "latency", label: "End-to-end duration", unit: "ms", baseline: 3120, simulated: 8940, uncertainty: 1240, polarity: "lower-is-better" },
      { key: "throughput", label: "Throughput", unit: "per-minute", baseline: 842, simulated: 1810, uncertainty: 160, polarity: "higher-is-better" },
      { key: "error", label: "Error probability", unit: "percent", baseline: 0.9, simulated: 4.6, uncertainty: 1.1, polarity: "lower-is-better" },
      { key: "sla-risk", label: "SLA breach risk", unit: "percent", baseline: 12, simulated: 71, uncertainty: 9, polarity: "lower-is-better" },
      { key: "cost", label: "Estimated run cost", unit: "currency", baseline: 4200, simulated: 11_800, uncertainty: 900, polarity: "lower-is-better" },
      { key: "saturation", label: "Peak capacity utilisation", unit: "percent", baseline: 54, simulated: 100, uncertainty: 0, polarity: "lower-is-better" },
    ],
    nodeOutcomes: outcomes("proc_order_fulfillment", 2.4, ["n_payment", "n_inventory"]),
    ...seriesPair(31_201, 3120, 1.87),
    verdict:
      "The payment step saturates before inventory does and becomes the binding constraint at roughly 2.1× current volume. Beyond that point additional traffic increases queueing rather than throughput.",
    verdictLevel: "unfavourable",
    confidence: 0.78,
    assumptions: [
      "The arrival profile matches the previous peak season in shape as well as magnitude.",
      "No autoscaling is applied — this models the topology as it exists today.",
      "Acquirer capacity is treated as fixed at the contracted rate limit.",
    ],
  },
  {
    id: "sim_dependency_loss",
    name: "Fraud Detection unavailable for 30 minutes",
    description: "Models complete loss of the fraud screening dependency with the current fallback policy.",
    processId: "proc_payment_processing",
    processName: "Payment Processing",
    status: "complete",
    createdAt: REFERENCE_NOW - 120 * HOUR,
    completedAt: REFERENCE_NOW - 120 * HOUR + 96_000,
    createdBy: "daniel.okoye@acme.com",
    runtimeSeconds: 96,
    levers: [{ ...LEVER_LIBRARY[2], enabled: true, target: "Fraud Detection" }],
    metrics: [
      { key: "latency", label: "Authorisation latency", unit: "ms", baseline: 517, simulated: 468, uncertainty: 34, polarity: "lower-is-better" },
      { key: "throughput", label: "Throughput", unit: "per-minute", baseline: 1240, simulated: 1240, uncertainty: 30, polarity: "higher-is-better" },
      { key: "error", label: "Error probability", unit: "percent", baseline: 1.8, simulated: 1.9, uncertainty: 0.3, polarity: "lower-is-better" },
      { key: "sla-risk", label: "SLA breach risk", unit: "percent", baseline: 34, simulated: 29, uncertainty: 6, polarity: "lower-is-better" },
      { key: "cost", label: "Estimated exposure", unit: "currency", baseline: 0, simulated: 24_600, uncertainty: 8200, polarity: "lower-is-better" },
      { key: "saturation", label: "Peak capacity utilisation", unit: "percent", baseline: 87, simulated: 84, uncertainty: 4, polarity: "lower-is-better" },
    ],
    nodeOutcomes: outcomes("proc_payment_processing", 0.94, ["p_risk"]),
    ...seriesPair(31_301, 517, -0.09),
    verdict:
      "Latency improves because the screening hop is removed, which is exactly the wrong reason to feel reassured. The current fallback is fail-open, so the modelled cost is fraud exposure rather than operational delay.",
    verdictLevel: "mixed",
    confidence: 0.71,
    assumptions: [
      "Fallback policy remains fail-open, as currently configured.",
      "Fraud rate during the window matches the trailing 90-day rate for unscreened traffic.",
      "Exposure is estimated from historical chargeback rates and carries wide uncertainty.",
    ],
  },
  {
    id: "sim_sla_tightening",
    name: "Tighten support SLA to 2 hours",
    description: "Models the effect of reducing the first-response target from four hours to two.",
    processId: "proc_support_resolution",
    processName: "Support Resolution",
    status: "complete",
    createdAt: REFERENCE_NOW - 190 * HOUR,
    completedAt: REFERENCE_NOW - 190 * HOUR + 142_000,
    createdBy: "tomas.guerreiro@acme.com",
    runtimeSeconds: 142,
    levers: [{ ...LEVER_LIBRARY[3], enabled: true, value: 7_200_000 }],
    metrics: [
      { key: "latency", label: "First response time", unit: "ms", baseline: 5_400_000, simulated: 5_400_000, uncertainty: 420_000, polarity: "lower-is-better" },
      { key: "throughput", label: "Tickets resolved", unit: "per-minute", baseline: 38, simulated: 38, uncertainty: 2, polarity: "higher-is-better" },
      { key: "error", label: "Escalation rate", unit: "percent", baseline: 2.6, simulated: 2.6, uncertainty: 0.4, polarity: "lower-is-better" },
      { key: "sla-risk", label: "SLA breach risk", unit: "percent", baseline: 11, simulated: 58, uncertainty: 7, polarity: "lower-is-better" },
      { key: "cost", label: "Estimated penalty exposure", unit: "currency", baseline: 2400, simulated: 14_200, uncertainty: 2100, polarity: "lower-is-better" },
      { key: "saturation", label: "Agent utilisation", unit: "percent", baseline: 76, simulated: 76, uncertainty: 3, polarity: "lower-is-better" },
    ],
    nodeOutcomes: outcomes("proc_support_resolution", 1, ["s_tier2"]),
    ...seriesPair(31_401, 5_400_000, 0),
    verdict:
      "Changing the target changes only the measurement, not the process: breach risk rises from 11% to 58% with no operational improvement. Tightening the SLA would need to follow a staffing or routing change, not precede one.",
    verdictLevel: "unfavourable",
    confidence: 0.93,
    assumptions: [
      "Staffing levels and routing rules are unchanged.",
      "Ticket arrival distribution matches the trailing 30 days.",
    ],
  },
];

export const SIMULATION_BY_ID = new Map(SIMULATIONS.map((s) => [s.id, s]));
