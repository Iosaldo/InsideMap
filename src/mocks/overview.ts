import { REFERENCE_NOW } from "@/lib/constants";
import type { Metric } from "@/types/common";
import type { EmergingRisk, OperationalHealth } from "@/types/overview";
import { PROCESSES } from "./processes";
import { buildSeries, createRandom, roundSeries } from "./random";
import { RECOMMENDATIONS } from "./recommendations";
import { SIGNALS } from "./signals";

const MIN = 60_000;
const rng = createRandom(313131);

function kpiSeries(seed: number, base: number, drift: number, spike = 0) {
  return roundSeries(
    buildSeries({
      rng: createRandom(seed),
      points: 30,
      endsAt: REFERENCE_NOW,
      intervalMs: 30 * MIN,
      base,
      volatility: 0.04,
      drift,
      spike,
      min: 0,
    }),
    1,
  );
}

const activeSignals = SIGNALS.filter((s) => s.state === "active");
const atRisk = PROCESSES.filter((p) => p.status === "warning" || p.status === "critical");
const highPriorityRecs = RECOMMENDATIONS.filter(
  (r) => r.impact === "high" && (r.status === "proposed" || r.status === "under-review"),
);
const openRecs = RECOMMENDATIONS.filter((r) => r.status === "proposed" || r.status === "under-review");

const exposure = SIGNALS.filter((s) => s.state === "active").reduce(
  (acc, s) => acc + s.potentialImpact.amount,
  0,
);

export const OVERVIEW_KPIS: Metric[] = [
  {
    key: "active-processes",
    label: "Active Processes",
    value: 124,
    unit: "count",
    polarity: "neutral",
    delta: { absolute: 10, percent: 0.084, direction: "up" },
    series: kpiSeries(9001, 116, 0.07),
    description:
      "Processes with at least one event in the selected window. Discovered automatically from connected sources — no manual registration.",
  },
  {
    key: "at-risk-processes",
    label: "At-Risk Processes",
    value: atRisk.length,
    unit: "count",
    polarity: "lower-is-better",
    threshold: 5,
    delta: { absolute: 2, percent: 0.4, direction: "up" },
    series: kpiSeries(9002, 5, 0.42, 0.3),
    description:
      "Processes currently in a warning or critical state. Unobservable processes are counted separately — absence of data is not the same as a detected problem.",
  },
  {
    key: "active-signals",
    label: "Active Signals",
    value: activeSignals.length,
    unit: "count",
    polarity: "lower-is-better",
    delta: { absolute: -3, percent: -0.12, direction: "down" },
    series: kpiSeries(9003, 26, -0.14),
    description:
      "Detected anomalies that have not been acknowledged, resolved or muted. A signal is an observation, not yet a diagnosis.",
  },
  {
    key: "predicted-impact",
    label: "Predicted Impact",
    value: exposure,
    unit: "currency",
    polarity: "lower-is-better",
    delta: { absolute: 9_400, percent: 0.28, direction: "up" },
    series: kpiSeries(9004, exposure * 0.78, 0.3, 0.18),
    description:
      "Modelled operational exposure over the next 6 hours if every active signal continues on its current trajectory. This is a projection, not a booked loss.",
  },
  {
    key: "recommendations",
    label: "Recommendations",
    value: openRecs.length,
    unit: "count",
    polarity: "neutral",
    delta: { absolute: 4, percent: 0.4, direction: "up" },
    series: kpiSeries(9005, 10, 0.38),
    description: `Open recommendations awaiting a decision. ${highPriorityRecs.length} are high priority.`,
  },
];

export const HIGH_PRIORITY_RECOMMENDATION_COUNT = highPriorityRecs.length;

const healthSeries = roundSeries(
  buildSeries({
    rng: createRandom(9100),
    points: 96,
    endsAt: REFERENCE_NOW,
    intervalMs: 15 * MIN,
    base: 91,
    volatility: 0.012,
    drift: -0.045,
    spike: -0.0,
    min: 40,
    max: 100,
    seasonalAmplitude: 0.008,
  }),
  1,
);

// Pin the final point so the headline number and the chart cannot disagree.
healthSeries[healthSeries.length - 1] = { t: REFERENCE_NOW, value: 87 };

export const OPERATIONAL_HEALTH: OperationalHealth = {
  score: 87,
  previousScore: 91,
  status: "healthy-with-risks",
  statusLabel: "Healthy with emerging risks",
  average7d: 89.4,
  average30d: 90.8,
  series: healthSeries,
  contributions: [
    { key: "reliability", label: "Reliability", score: 93, weight: 0.3, delta: -1.2 },
    { key: "latency", label: "Latency", score: 78, weight: 0.25, delta: -7.4 },
    { key: "sla", label: "SLA adherence", score: 84, weight: 0.2, delta: -3.1 },
    { key: "capacity", label: "Capacity headroom", score: 81, weight: 0.15, delta: -4.8 },
    { key: "coverage", label: "Observability coverage", score: 96, weight: 0.1, delta: -2.0 },
  ],
};

export const EMERGING_RISKS: EmergingRisk[] = [
  {
    id: "risk_1",
    severity: "high",
    processId: "proc_payment_processing",
    processName: "Payment Processing",
    headline: "Increasing latency detected across 3 dependent services",
    detail:
      "Authorisation latency has risen 23% over 42 minutes while volume stayed flat. Order Fulfillment, Refund Handling and Subscription Renewal all depend on this path.",
    confidence: 0.91,
    detectedAt: REFERENCE_NOW - 42 * MIN,
    potentialImpact: { amount: 18_400, currency: "EUR" },
    signalId: "sig_pay_latency_drift",
    velocity: 0.33,
  },
  {
    id: "risk_2",
    severity: "critical",
    processId: "proc_payment_processing",
    processName: "Payment Processing",
    headline: "Lock contention on a relation shared by three processes",
    detail:
      "Ledger lock wait time is 5.1× its trailing median with two transactions past the advisory threshold. Every writer on the relation is affected.",
    confidence: 0.87,
    detectedAt: REFERENCE_NOW - 38 * MIN,
    potentialImpact: { amount: 9_200, currency: "EUR" },
    signalId: "sig_ledger_lock_wait",
    velocity: 0.41,
  },
  {
    id: "risk_3",
    severity: "high",
    processId: "proc_invoice_generation",
    processName: "Invoice Generation",
    headline: "Render queue growing without a drain interval",
    detail:
      "Arrival rate has exceeded service rate for 96 consecutive minutes with no scaling events. The nightly billing window is at risk.",
    confidence: 0.88,
    detectedAt: REFERENCE_NOW - 96 * MIN,
    potentialImpact: { amount: 6_100, currency: "EUR" },
    signalId: "sig_invoice_queue_depth",
    velocity: 0.19,
  },
  {
    id: "risk_4",
    severity: "medium",
    processId: "proc_support_resolution",
    processName: "Support Resolution",
    headline: "Escalation rate rising in the billing queue",
    detail:
      "Tier-1 escalations for billing tickets are running at 2.4× the technical rate, concentrated on a single escalation reason.",
    confidence: 0.76,
    detectedAt: REFERENCE_NOW - 184 * MIN,
    potentialImpact: { amount: 2_800, currency: "EUR" },
    signalId: "sig_gen_3",
    velocity: 0.08,
  },
  {
    id: "risk_5",
    severity: "medium",
    processId: "proc_identity_verification",
    processName: "Identity Verification",
    headline: "Process has been unobservable for 3h 34m",
    detail:
      "The only collector for this process stopped reporting. Absence of signal is not evidence of health — this process is currently unmeasured.",
    confidence: 0.99,
    detectedAt: REFERENCE_NOW - 214 * MIN,
    potentialImpact: { amount: 0, currency: "EUR" },
    signalId: "sig_idv_collector_silent",
    velocity: 0,
  },
];

/** Rough hourly buckets for the dashboard event volume strip. */
export const EVENT_VOLUME_BUCKETS = Array.from({ length: 24 }, (_, i) => {
  const t = REFERENCE_NOW - (23 - i) * 3_600_000;
  const seasonal = 1 + Math.sin(((i - 6) / 24) * Math.PI * 2) * 0.32;
  const total = Math.round(210_000 * seasonal * rng.float(0.94, 1.06));
  return {
    t,
    total,
    failures: Math.round(total * rng.float(0.004, 0.021)),
    degraded: Math.round(total * rng.float(0.002, 0.014)),
  };
});
