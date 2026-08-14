import { REFERENCE_NOW } from "@/lib/constants";
import type { Severity } from "@/types/common";
import type { Signal, SignalCategory, SignalState } from "@/types/signal";
import { PROCESS_BLUEPRINTS } from "./processes";
import { buildSeries, createRandom, roundSeries } from "./random";

const MIN = 60_000;
const rng = createRandom(424242);

function series(base: number, spike: number, points = 36, seed = 1) {
  const r = createRandom(seed);
  return roundSeries(
    buildSeries({
      rng: r,
      points,
      endsAt: REFERENCE_NOW,
      intervalMs: 5 * MIN,
      base,
      volatility: 0.05,
      spike,
      min: 0,
    }),
    1,
  );
}

/**
 * The first four signals are hand-authored: they carry the narrative the whole
 * product is built around (payment latency -> database contention -> a
 * recommendation -> a simulation). The remainder are generated so the console
 * looks like a real, busy environment rather than a curated demo.
 */
const AUTHORED: Signal[] = [
  {
    id: "sig_pay_latency_drift",
    title: "Sustained latency increase in Payment Processing",
    category: "latency",
    severity: "high",
    state: "active",
    confidence: 0.94,
    detectedAt: REFERENCE_NOW - 42 * MIN,
    lastSeenAt: REFERENCE_NOW - 2 * MIN,
    durationMinutes: 42,
    processId: "proc_payment_processing",
    processName: "Payment Processing",
    summary:
      "Authorisation latency has risen steadily for 42 minutes while transaction volume stayed flat. Three dependent processes are already showing knock-on delay.",
    evidence: [
      {
        id: "ev_lat_1",
        statement: "Mean authorisation latency increased 23% against the 7-day baseline for this hour.",
        measurement: "420ms → 517ms (baseline 419ms ±18ms)",
        observedAt: REFERENCE_NOW - 42 * MIN,
        source: "Internal API · payment.authorize",
        baseline: 419,
        series: series(430, 0.28, 36, 91),
      },
      {
        id: "ev_lat_2",
        statement: "Request volume remained inside its normal band throughout the window.",
        measurement: "1,240/min (7-day band 1,180–1,310/min)",
        observedAt: REFERENCE_NOW - 40 * MIN,
        source: "Internal API · payment.authorize",
        baseline: 1245,
        series: series(1240, 0.01, 36, 92),
      },
      {
        id: "ev_lat_3",
        statement: "PostgreSQL ledger response time rose in the same window.",
        measurement: "48ms → 164ms p95, lock wait time up 5.1×",
        observedAt: REFERENCE_NOW - 38 * MIN,
        source: "PostgreSQL · ledger",
        baseline: 48,
        series: series(52, 2.2, 36, 93),
      },
      {
        id: "ev_lat_4",
        statement: "The pattern has persisted for 42 minutes without self-correcting.",
        measurement: "42 consecutive minutes above the +2σ threshold",
        observedAt: REFERENCE_NOW - 2 * MIN,
        source: "Anomaly detector · ewma-latency-v4",
      },
      {
        id: "ev_lat_5",
        statement: "Invoice Generation began a bulk write cycle 6 minutes before onset.",
        measurement: "18,400 ledger writes/min, 4.2× the hourly median",
        observedAt: REFERENCE_NOW - 48 * MIN,
        source: "PostgreSQL · ledger",
        baseline: 4380,
        series: series(4400, 3.1, 36, 94),
      },
    ],
    hypotheses: [
      {
        id: "hyp_pay_1",
        statement:
          "Write contention on the shared ledger table is the most likely contributing factor.",
        likelihood: 0.87,
        supportingEvidenceIds: ["ev_lat_3", "ev_lat_5", "ev_lat_2"],
        contradictingEvidenceIds: [],
        verificationStep:
          "Inspect pg_locks for the ledger relation during a spike window and confirm blocking sessions originate from the invoicing job.",
      },
      {
        id: "hyp_pay_2",
        statement: "Upstream degradation at the card acquirer is contributing a smaller share.",
        likelihood: 0.31,
        supportingEvidenceIds: ["ev_lat_1"],
        contradictingEvidenceIds: ["ev_lat_2"],
        verificationStep:
          "Compare acquirer-reported round-trip time against locally measured latency for the same request ids.",
      },
      {
        id: "hyp_pay_3",
        statement: "Connection pool saturation on the payments service.",
        likelihood: 0.18,
        supportingEvidenceIds: ["ev_lat_3"],
        contradictingEvidenceIds: ["ev_lat_2"],
        verificationStep:
          "Check pool checkout wait time and active connection count against the configured ceiling.",
      },
    ],
    potentialImpact: { amount: 18_400, currency: "EUR" },
    impactStatement:
      "At the current rate, projected exposure over the next 6 hours is €18,400 in delayed settlement and elevated abandonment.",
    affectedDependencies: ["PostgreSQL · ledger", "Stripe"],
    relatedEventIds: [],
    relatedSignalIds: ["sig_ledger_lock_wait", "sig_invoice_queue_depth"],
    recommendationIds: ["rec_async_invoice_queue", "rec_payment_pool_tuning"],
    detector: "ewma-latency-v4",
    recurrence: 3,
  },
  {
    id: "sig_ledger_lock_wait",
    title: "Lock wait time elevated on ledger relation",
    category: "dependency",
    severity: "critical",
    state: "active",
    confidence: 0.91,
    detectedAt: REFERENCE_NOW - 38 * MIN,
    lastSeenAt: REFERENCE_NOW - 1 * MIN,
    durationMinutes: 38,
    processId: "proc_payment_processing",
    processName: "Payment Processing",
    summary:
      "Blocking sessions on the shared ledger table are holding row locks well beyond the normal envelope, affecting every writer on the relation.",
    evidence: [
      {
        id: "ev_lock_1",
        statement: "Average lock wait time increased 5.1× against the trailing 24-hour median.",
        measurement: "14ms → 71ms mean wait",
        observedAt: REFERENCE_NOW - 38 * MIN,
        source: "PostgreSQL · ledger",
        baseline: 14,
        series: series(16, 3.4, 36, 95),
      },
      {
        id: "ev_lock_2",
        statement: "Two long-running transactions exceeded the 30-second advisory threshold.",
        measurement: "Longest open transaction: 4m 12s",
        observedAt: REFERENCE_NOW - 22 * MIN,
        source: "PostgreSQL · ledger",
      },
      {
        id: "ev_lock_3",
        statement: "Three distinct processes write to this relation concurrently.",
        measurement: "Payment Processing, Invoice Generation, Refund Handling",
        observedAt: REFERENCE_NOW - 35 * MIN,
        source: "Process map · dependency edges",
      },
    ],
    hypotheses: [
      {
        id: "hyp_lock_1",
        statement:
          "The invoicing batch job is holding locks across its full write cycle rather than committing incrementally.",
        likelihood: 0.83,
        supportingEvidenceIds: ["ev_lock_2", "ev_lock_3"],
        contradictingEvidenceIds: [],
        verificationStep:
          "Trace one invoicing run and record commit boundaries against lock acquisition timestamps.",
      },
      {
        id: "hyp_lock_2",
        statement: "Autovacuum is falling behind on the relation, inflating scan cost under load.",
        likelihood: 0.24,
        supportingEvidenceIds: ["ev_lock_1"],
        contradictingEvidenceIds: [],
        verificationStep: "Compare dead tuple count and last autovacuum timestamp for the relation.",
      },
    ],
    potentialImpact: { amount: 9_200, currency: "EUR" },
    impactStatement:
      "Three processes share this relation; sustained contention puts €9,200 of settlement throughput at risk per 6-hour window.",
    affectedDependencies: ["PostgreSQL · ledger"],
    relatedEventIds: [],
    relatedSignalIds: ["sig_pay_latency_drift"],
    recommendationIds: ["rec_async_invoice_queue"],
    detector: "dependency-health-v2",
    recurrence: 5,
  },
  {
    id: "sig_invoice_queue_depth",
    title: "Invoice rendering queue depth growing without drain",
    category: "capacity",
    severity: "high",
    state: "active",
    confidence: 0.88,
    detectedAt: REFERENCE_NOW - 96 * MIN,
    lastSeenAt: REFERENCE_NOW - 3 * MIN,
    durationMinutes: 96,
    processId: "proc_invoice_generation",
    processName: "Invoice Generation",
    summary:
      "Queue depth has grown monotonically for 96 minutes. Worker concurrency is unchanged, so arrival rate now exceeds service rate.",
    evidence: [
      {
        id: "ev_q_1",
        statement: "Pending renders grew from 340 to 4,180 with no drain interval.",
        measurement: "340 → 4,180 pending (arrival 214/min, service 176/min)",
        observedAt: REFERENCE_NOW - 96 * MIN,
        source: "Render Workers",
        baseline: 380,
        series: series(400, 9.5, 36, 96),
      },
      {
        id: "ev_q_2",
        statement: "Worker concurrency has been constant throughout the window.",
        measurement: "12 workers, 0 scaling events",
        observedAt: REFERENCE_NOW - 96 * MIN,
        source: "Render Workers",
      },
      {
        id: "ev_q_3",
        statement: "Per-render duration is stable, so the workers are not themselves degraded.",
        measurement: "768ms mean (24-hour median 741ms)",
        observedAt: REFERENCE_NOW - 20 * MIN,
        source: "Render Workers",
        baseline: 741,
      },
    ],
    hypotheses: [
      {
        id: "hyp_q_1",
        statement: "The queue is under-provisioned for the current billing cycle peak.",
        likelihood: 0.79,
        supportingEvidenceIds: ["ev_q_1", "ev_q_2", "ev_q_3"],
        contradictingEvidenceIds: [],
        verificationStep:
          "Compare arrival rate against the same day in the previous two billing cycles.",
      },
      {
        id: "hyp_q_2",
        statement: "A subset of invoices with unusually large line-item counts is skewing service time.",
        likelihood: 0.22,
        supportingEvidenceIds: [],
        contradictingEvidenceIds: ["ev_q_3"],
        verificationStep: "Segment render duration by line-item count decile.",
      },
    ],
    potentialImpact: { amount: 6_100, currency: "EUR" },
    impactStatement:
      "If the trend continues, the nightly billing window will be missed, deferring €6,100 of invoiced revenue by one day.",
    affectedDependencies: ["Render Workers", "PostgreSQL · billing"],
    relatedEventIds: [],
    relatedSignalIds: ["sig_ledger_lock_wait"],
    recommendationIds: ["rec_async_invoice_queue", "rec_render_autoscale"],
    detector: "queue-growth-v3",
    recurrence: 2,
  },
  {
    id: "sig_idv_collector_silent",
    title: "No telemetry received from Identity Verification",
    category: "anomaly",
    severity: "medium",
    state: "active",
    confidence: 0.99,
    detectedAt: REFERENCE_NOW - 214 * MIN,
    lastSeenAt: REFERENCE_NOW - 4 * MIN,
    durationMinutes: 214,
    processId: "proc_identity_verification",
    processName: "Identity Verification",
    summary:
      "The collector for this process stopped reporting 3h 34m ago. Health cannot be evaluated — this is an absence of data, not a healthy state.",
    evidence: [
      {
        id: "ev_idv_1",
        statement: "Zero events ingested since the last successful batch.",
        measurement: "0 events in 214 minutes (expected ≈ 4,700)",
        observedAt: REFERENCE_NOW - 214 * MIN,
        source: "Collector · idv-eu-west",
      },
      {
        id: "ev_idv_2",
        statement: "The collector heartbeat endpoint is not responding.",
        measurement: "12 consecutive heartbeat timeouts",
        observedAt: REFERENCE_NOW - 210 * MIN,
        source: "Collector · idv-eu-west",
      },
    ],
    hypotheses: [
      {
        id: "hyp_idv_1",
        statement: "The collector process or its host is unavailable.",
        likelihood: 0.72,
        supportingEvidenceIds: ["ev_idv_1", "ev_idv_2"],
        contradictingEvidenceIds: [],
        verificationStep: "Check the collector host status and container restart history.",
      },
      {
        id: "hyp_idv_2",
        statement: "Credentials for the IDV provider expired, halting ingestion silently.",
        likelihood: 0.35,
        supportingEvidenceIds: ["ev_idv_1"],
        contradictingEvidenceIds: ["ev_idv_2"],
        verificationStep: "Verify the integration credential expiry date and last successful auth.",
      },
    ],
    potentialImpact: { amount: 0, currency: "EUR" },
    impactStatement:
      "No financial exposure has been measured, because the process cannot currently be observed at all.",
    affectedDependencies: ["IDV Provider"],
    relatedEventIds: [],
    relatedSignalIds: [],
    recommendationIds: ["rec_idv_collector_failover"],
    detector: "collector-liveness-v1",
    recurrence: 1,
  },
];

const GENERATED_TEMPLATES: Array<{
  title: string;
  category: SignalCategory;
  detail: string;
  evidence: [string, string][];
  hypothesis: string;
  verification: string;
}> = [
  {
    title: "Error rate above threshold",
    category: "failure-risk",
    detail:
      "Failure share crossed the configured threshold and has not returned inside the band.",
    evidence: [
      ["Failure share rose above the configured ceiling.", "1.2% → 3.4% of runs"],
      ["Retry success rate fell in the same window.", "94% → 71% of retries succeeding"],
      ["The increase is concentrated in a single downstream call.", "82% of failures on one dependency"],
    ],
    hypothesis: "A downstream dependency is returning transient errors under load.",
    verification: "Break failures down by downstream status code and correlate with dependency load.",
  },
  {
    title: "SLA breach risk within the next 4 hours",
    category: "sla",
    detail:
      "Current trajectory intersects the contractual target before the end of the reporting window.",
    evidence: [
      ["Compliance is trending down at a steady rate.", "-0.8pp per hour over 5 hours"],
      ["Remaining error budget is nearly exhausted.", "11% of monthly budget left, 9 days remaining"],
    ],
    hypothesis: "Sustained latency drift will exhaust the error budget before month end.",
    verification: "Recompute burn rate excluding the two known maintenance windows.",
  },
  {
    title: "Throughput below expected band",
    category: "anomaly",
    detail: "Completed runs per minute fell outside the seasonal expectation for this hour.",
    evidence: [
      ["Throughput dropped below the seasonal lower bound.", "842/min vs expected 1,010–1,180/min"],
      ["Upstream arrival rate is unchanged.", "Arrivals within 2% of the weekly median"],
    ],
    hypothesis: "Work is accumulating upstream rather than demand having fallen.",
    verification: "Compare arrival and completion counters for the same interval.",
  },
  {
    title: "Step duration distribution shifted",
    category: "behavior-change",
    detail:
      "The shape of the duration distribution changed without a corresponding change in the mean.",
    evidence: [
      ["The distribution became bimodal in the last 3 hours.", "KS statistic 0.31 against the 7-day reference"],
      ["The mean is unchanged, so simple threshold alerts did not fire.", "Mean within 1.5% of baseline"],
    ],
    hypothesis: "A deployment introduced a slow path taken by a subset of traffic.",
    verification: "Segment durations by build version and by feature flag cohort.",
  },
  {
    title: "Dependency saturation approaching limit",
    category: "capacity",
    detail: "A shared dependency is operating close to its configured ceiling.",
    evidence: [
      ["Connection pool utilisation is sustained above the warning line.", "87% of 200 connections in use"],
      ["Checkout wait time became non-zero.", "0ms → 34ms mean wait"],
    ],
    hypothesis: "Concurrent demand now exceeds what the pool was sized for.",
    verification: "Compare peak concurrency against the pool ceiling over the last 14 days.",
  },
  {
    title: "Retry storm detected",
    category: "failure-risk",
    detail: "Retry volume grew faster than the underlying failure volume that triggers it.",
    evidence: [
      ["Retry attempts per failure exceeded the configured maximum.", "6.2 attempts per failure (max 3)"],
      ["Retry traffic is now a material share of total load.", "19% of requests are retries"],
    ],
    hypothesis: "Retry backoff is not being applied on one of the call paths.",
    verification: "Inspect inter-attempt intervals for the affected call path.",
  },
  {
    title: "External dependency latency degradation",
    category: "dependency",
    detail: "A third-party endpoint is responding more slowly than its published envelope.",
    evidence: [
      ["Provider round-trip time doubled against the trailing week.", "268ms → 541ms p95"],
      ["The provider status page reports no incident.", "No advisory published"],
    ],
    hypothesis: "Regional routing to the provider changed, adding network latency.",
    verification: "Compare latency by egress region and resolve the provider endpoint per region.",
  },
  {
    title: "Unusual off-hours activity volume",
    category: "behavior-change",
    detail: "Volume during a normally quiet window is materially above the seasonal expectation.",
    evidence: [
      ["Off-hours volume is well above the seasonal band.", "3.1× the 30-day median for this hour"],
      ["The increase originates from a small number of accounts.", "4 accounts account for 78% of the increase"],
    ],
    hypothesis: "A customer-side batch job was rescheduled into the quiet window.",
    verification: "Group the increase by account and confirm intent with the account team.",
  },
];

const SEVERITY_MIX: Array<[Severity, number]> = [
  ["critical", 1],
  ["high", 3],
  ["medium", 4],
  ["low", 2],
];

const STATE_MIX: Array<[SignalState, number]> = [
  ["active", 6],
  ["acknowledged", 2],
  ["resolved", 2],
  ["muted", 1],
];

const OBSERVABLE_PROCESSES = PROCESS_BLUEPRINTS.filter((bp) => bp.status !== "unknown");

function buildGenerated(index: number): Signal {
  const template = GENERATED_TEMPLATES[index % GENERATED_TEMPLATES.length];
  const bp = OBSERVABLE_PROCESSES[(index * 3 + 1) % OBSERVABLE_PROCESSES.length];
  const severity = rng.weighted(SEVERITY_MIX);
  const state = rng.weighted(STATE_MIX);
  const detectedAt = REFERENCE_NOW - rng.int(8, 2200) * MIN;
  const durationMinutes = rng.int(6, 180);
  const confidence = Math.round(rng.float(0.61, 0.96) * 100) / 100;
  const id = `sig_gen_${index + 1}`;

  const evidence = template.evidence.map(([statement, measurement], i) => ({
    id: `${id}_ev_${i + 1}`,
    statement,
    measurement,
    observedAt: detectedAt + i * 4 * MIN,
    source: bp.dependencies[i % bp.dependencies.length]?.name ?? "Internal API",
    series: i === 0 ? series(rng.float(40, 900), rng.float(0.3, 1.4), 24, 700 + index * 7) : undefined,
  }));

  return {
    id,
    title: `${template.title} · ${bp.name}`,
    category: template.category,
    severity,
    state,
    confidence,
    detectedAt,
    lastSeenAt: detectedAt + durationMinutes * MIN,
    durationMinutes,
    processId: bp.id,
    processName: bp.name,
    summary: template.detail,
    evidence,
    hypotheses: [
      {
        id: `${id}_hyp_1`,
        statement: template.hypothesis,
        likelihood: Math.round(Math.min(0.92, confidence + 0.02) * 100) / 100,
        supportingEvidenceIds: evidence.map((e) => e.id),
        contradictingEvidenceIds: [],
        verificationStep: template.verification,
      },
      {
        id: `${id}_hyp_2`,
        statement: "A concurrent deployment altered the behaviour of this step.",
        likelihood: Math.round(rng.float(0.12, 0.34) * 100) / 100,
        supportingEvidenceIds: [evidence[0].id],
        contradictingEvidenceIds: evidence.slice(1).map((e) => e.id),
        verificationStep: "Correlate the onset timestamp with the deployment log for this service.",
      },
    ],
    potentialImpact: {
      amount: severity === "critical" ? rng.int(9, 24) * 1000 : severity === "high" ? rng.int(3, 12) * 1000 : rng.int(200, 3200),
      currency: "EUR",
    },
    impactStatement:
      "Impact is estimated from the affected run volume and the historical cost of comparable degradations.",
    affectedDependencies: bp.dependencies.slice(0, 2).map((d) => d.name),
    relatedEventIds: [],
    relatedSignalIds: [],
    recommendationIds: [],
    detector: rng.pick([
      "ewma-latency-v4",
      "dependency-health-v2",
      "queue-growth-v3",
      "distribution-shift-v1",
      "budget-burn-v2",
    ]),
    recurrence: rng.int(1, 9),
    acknowledgedBy: state === "acknowledged" ? "daniel.okoye@acme.com" : undefined,
  };
}

export const SIGNALS: Signal[] = [
  ...AUTHORED,
  ...Array.from({ length: 16 }, (_, i) => buildGenerated(i)),
];

export const SIGNAL_BY_ID = new Map(SIGNALS.map((s) => [s.id, s]));
