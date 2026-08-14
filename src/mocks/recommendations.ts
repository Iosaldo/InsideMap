import { REFERENCE_NOW } from "@/lib/constants";
import type { Severity } from "@/types/common";
import type {
  EffortLevel,
  ImpactLevel,
  Recommendation,
  RecommendationStatus,
} from "@/types/recommendation";
import { PROCESS_BLUEPRINTS } from "./processes";
import { createRandom } from "./random";

const HOUR = 3_600_000;
const rng = createRandom(551122);

const AUTHORED: Recommendation[] = [
  {
    id: "rec_async_invoice_queue",
    title: "Move invoice ledger writes to an asynchronous queue",
    status: "proposed",
    impact: "high",
    effort: "medium",
    risk: "low",
    confidence: 0.91,
    improvementRange: [24, 38],
    processId: "proc_invoice_generation",
    processName: "Invoice Generation",
    createdAt: REFERENCE_NOW - 3 * HOUR,
    category: "Contention",
    problem:
      "Invoice Generation writes to the shared ledger relation synchronously inside its render loop. During the billing peak this holds row locks for the duration of each batch, which blocks Payment Processing and Refund Handling on the same relation.",
    reasoning:
      "Payment authorisation latency rose 23% over 42 minutes while transaction volume stayed flat. Ledger lock wait time rose 5.1× in the same window, and the onset follows the start of the invoicing batch cycle by roughly six minutes. Three processes write to this relation, and the two that degraded are exactly the two that share it.",
    proposedSolution:
      "Publish ledger entries from the invoicing path to a durable queue and drain them with a dedicated consumer that commits in bounded batches. Payment and refund writes keep their existing synchronous path, so the critical revenue flow is unchanged.",
    implementationSteps: [
      {
        order: 1,
        title: "Introduce the ledger-write topic",
        detail:
          "Create a partitioned topic keyed by account id so entries for one account stay ordered. Retention 7 days to allow replay.",
        owner: "Payments Core",
        estimate: "2 days",
      },
      {
        order: 2,
        title: "Dual-write behind a flag",
        detail:
          "Emit to the queue alongside the existing synchronous write, and reconcile nightly to prove equivalence before cutting over.",
        owner: "Billing",
        estimate: "3 days",
      },
      {
        order: 3,
        title: "Bounded-batch consumer",
        detail:
          "Consumer commits every 500 entries or 250ms, whichever comes first, capping lock hold time regardless of batch size.",
        owner: "Payments Core",
        estimate: "4 days",
      },
      {
        order: 4,
        title: "Cut over and remove the synchronous path",
        detail:
          "Flip the flag per region, hold for one full billing cycle, then delete the synchronous branch.",
        owner: "Billing",
        estimate: "2 days",
      },
    ],
    projectedMetrics: [
      {
        key: "pay_latency",
        label: "Payment authorisation latency",
        unit: "ms",
        current: 517,
        projected: 392,
        uncertainty: 41,
        polarity: "lower-is-better",
      },
      {
        key: "lock_wait",
        label: "Ledger lock wait",
        unit: "ms",
        current: 71,
        projected: 11,
        uncertainty: 6,
        polarity: "lower-is-better",
      },
      {
        key: "invoice_throughput",
        label: "Invoice throughput",
        unit: "per-minute",
        current: 176,
        projected: 232,
        uncertainty: 24,
        polarity: "higher-is-better",
      },
      {
        key: "sla",
        label: "Payment SLA compliance",
        unit: "percent",
        current: 91.4,
        projected: 97.8,
        uncertainty: 1.4,
        polarity: "higher-is-better",
      },
    ],
    risks: [
      {
        id: "risk_async_1",
        statement:
          "Ledger entries become eventually consistent; a reader immediately after invoicing may see a stale balance.",
        likelihood: "medium",
        mitigation:
          "Expose a read-your-writes path for the invoicing UI by reading from the queue's committed offset rather than the table.",
      },
      {
        id: "risk_async_2",
        statement: "A consumer outage silently accumulates a backlog of unwritten entries.",
        likelihood: "low",
        mitigation:
          "Alert on consumer lag above 30 seconds and page at 5 minutes. Backlog is bounded by topic retention.",
      },
      {
        id: "risk_async_3",
        statement: "Ordering guarantees change for accounts spanning multiple partitions.",
        likelihood: "low",
        mitigation: "Key partitions by account id so per-account ordering is preserved by construction.",
      },
    ],
    evidenceSignalIds: ["sig_pay_latency_drift", "sig_ledger_lock_wait", "sig_invoice_queue_depth"],
    evidenceStatements: [
      "Ledger lock wait time increased 5.1× against the trailing 24-hour median.",
      "Payment latency rose 23% while transaction volume stayed inside its normal band.",
      "Onset follows the invoicing batch start by approximately six minutes, across three separate occurrences in 30 days.",
    ],
    estimatedSavings: { amount: 31_200, currency: "EUR" },
    decisions: [],
    linkedSimulationId: "sim_async_queue",
  },
  {
    id: "rec_payment_pool_tuning",
    title: "Raise the payments connection pool ceiling and add checkout timeouts",
    status: "under-review",
    impact: "medium",
    effort: "low",
    risk: "medium",
    confidence: 0.74,
    improvementRange: [8, 15],
    processId: "proc_payment_processing",
    processName: "Payment Processing",
    createdAt: REFERENCE_NOW - 5 * HOUR,
    category: "Capacity",
    problem:
      "The payments service pool is sized at 200 connections and has been sustained above 87% utilisation during peak. Checkout wait time became non-zero eleven days ago and has been growing since.",
    reasoning:
      "Pool utilisation and checkout wait time are correlated at r=0.86 over the last 14 days. This is a contributing factor rather than the primary one: latency also rises during windows where utilisation stays below 70%, so the pool is amplifying a problem it did not create.",
    proposedSolution:
      "Increase the ceiling to 320 connections, add a 250ms checkout timeout so saturation surfaces as a fast failure rather than a slow one, and emit pool metrics per call path.",
    implementationSteps: [
      {
        order: 1,
        title: "Verify database headroom",
        detail:
          "Confirm max_connections and per-connection memory allow the higher ceiling across all service replicas.",
        owner: "Platform",
        estimate: "0.5 days",
      },
      {
        order: 2,
        title: "Raise ceiling in staging and load-test",
        detail: "Run a 2× peak profile and record checkout wait distribution.",
        owner: "Payments Core",
        estimate: "1 day",
      },
      {
        order: 3,
        title: "Roll out with a checkout timeout",
        detail: "Deploy per region with the timeout enabled from the start so failures stay fast.",
        owner: "Payments Core",
        estimate: "1 day",
      },
    ],
    projectedMetrics: [
      {
        key: "checkout_wait",
        label: "Pool checkout wait",
        unit: "ms",
        current: 34,
        projected: 4,
        uncertainty: 3,
        polarity: "lower-is-better",
      },
      {
        key: "pay_latency",
        label: "Payment authorisation latency",
        unit: "ms",
        current: 517,
        projected: 468,
        uncertainty: 38,
        polarity: "lower-is-better",
      },
    ],
    risks: [
      {
        id: "risk_pool_1",
        statement:
          "A higher ceiling pushes more concurrent work onto a database that is already showing contention.",
        likelihood: "high",
        mitigation:
          "Sequence this after the invoicing queue change so the contention source is removed first.",
      },
      {
        id: "risk_pool_2",
        statement: "Per-connection memory at 320 connections may exceed the instance budget.",
        likelihood: "medium",
        mitigation: "Verify work_mem × max_connections against instance memory before rollout.",
      },
    ],
    evidenceSignalIds: ["sig_pay_latency_drift"],
    evidenceStatements: [
      "Pool utilisation sustained above 87% of a 200-connection ceiling during peak.",
      "Checkout wait rose from 0ms to 34ms mean over eleven days.",
      "Correlation between utilisation and wait time is r=0.86 over 14 days.",
    ],
    estimatedSavings: { amount: 7_400, currency: "EUR" },
    decisions: [
      {
        at: REFERENCE_NOW - 2 * HOUR,
        by: "marta.ribeiro@acme.com",
        action: "review-requested",
        note: "Want the queue change landed first — this makes contention worse if applied on its own.",
      },
    ],
  },
  {
    id: "rec_render_autoscale",
    title: "Autoscale invoice render workers on queue depth",
    status: "approved",
    impact: "high",
    effort: "low",
    risk: "low",
    confidence: 0.86,
    improvementRange: [30, 44],
    processId: "proc_invoice_generation",
    processName: "Invoice Generation",
    createdAt: REFERENCE_NOW - 26 * HOUR,
    category: "Capacity",
    problem:
      "Render worker count is fixed at 12. During billing peaks the arrival rate exceeds service rate and the queue grows monotonically until the peak passes.",
    reasoning:
      "Per-render duration is stable at 768ms against a 741ms median, so the workers are not degraded — there are simply too few of them. Arrival rate exceeded service rate for 96 consecutive minutes with zero scaling events.",
    proposedSolution:
      "Scale worker count on queue depth with a target of 400 pending items, bounded between 8 and 48 workers, with a 90-second cooldown to avoid oscillation.",
    implementationSteps: [
      {
        order: 1,
        title: "Expose queue depth as a scaling metric",
        detail: "Publish depth to the autoscaler metrics endpoint at 15-second resolution.",
        owner: "Platform",
        estimate: "1 day",
      },
      {
        order: 2,
        title: "Configure the scaling policy",
        detail: "Target 400 pending, min 8, max 48, cooldown 90s scale-in / 30s scale-out.",
        owner: "Billing",
        estimate: "0.5 days",
      },
    ],
    projectedMetrics: [
      {
        key: "queue_depth",
        label: "Peak queue depth",
        unit: "count",
        current: 4180,
        projected: 520,
        uncertainty: 180,
        polarity: "lower-is-better",
      },
      {
        key: "invoice_latency",
        label: "Invoice end-to-end duration",
        unit: "ms",
        current: 2260,
        projected: 1380,
        uncertainty: 210,
        polarity: "lower-is-better",
      },
    ],
    risks: [
      {
        id: "risk_scale_1",
        statement: "More concurrent renderers increases read load on the billing database.",
        likelihood: "medium",
        mitigation: "Cap at 48 workers, which stays inside the measured read capacity headroom.",
      },
    ],
    evidenceSignalIds: ["sig_invoice_queue_depth"],
    evidenceStatements: [
      "Queue grew from 340 to 4,180 pending with zero scaling events.",
      "Arrival rate 214/min against a service rate of 176/min.",
      "Per-render duration stable at 768ms, ruling out worker degradation.",
    ],
    estimatedSavings: { amount: 12_800, currency: "EUR" },
    decisions: [
      {
        at: REFERENCE_NOW - 20 * HOUR,
        by: "hannah.weiss@acme.com",
        action: "approved",
        note: "Low risk and clearly bounded. Scheduled for the Thursday window.",
      },
    ],
    linkedSimulationId: "sim_render_capacity",
  },
  {
    id: "rec_idv_collector_failover",
    title: "Add a standby collector for Identity Verification telemetry",
    status: "proposed",
    impact: "medium",
    effort: "medium",
    risk: "low",
    confidence: 0.82,
    improvementRange: [0, 0],
    processId: "proc_identity_verification",
    processName: "Identity Verification",
    createdAt: REFERENCE_NOW - 3 * HOUR,
    category: "Observability",
    problem:
      "Identity Verification has been unobservable for 3h 34m because its single collector stopped reporting. The process may be perfectly healthy or entirely broken — there is currently no way to tell.",
    reasoning:
      "A single collector in one region is a single point of failure for observability. This is the third silent gap in 90 days, each lasting over an hour.",
    proposedSolution:
      "Deploy a standby collector in a second region with automatic promotion after 60 seconds of heartbeat loss, and alert on the absence of expected event volume rather than only on error events.",
    implementationSteps: [
      {
        order: 1,
        title: "Deploy the standby collector",
        detail: "Provision in eu-central-1 with the same credentials and a passive subscription.",
        owner: "Platform",
        estimate: "2 days",
      },
      {
        order: 2,
        title: "Add absence-of-signal alerting",
        detail:
          "Alert when ingested volume falls below 20% of the seasonal expectation for 5 consecutive minutes.",
        owner: "Trust & Safety",
        estimate: "1 day",
      },
    ],
    projectedMetrics: [
      {
        key: "blind_time",
        label: "Observability gap per incident",
        unit: "ms",
        current: 12_840_000,
        projected: 60_000,
        uncertainty: 30_000,
        polarity: "lower-is-better",
      },
    ],
    risks: [
      {
        id: "risk_idv_1",
        statement: "Both collectors ingesting simultaneously during promotion could duplicate events.",
        likelihood: "low",
        mitigation: "Deduplicate on the provider's event id at ingest.",
      },
    ],
    evidenceSignalIds: ["sig_idv_collector_silent"],
    evidenceStatements: [
      "Zero events ingested in 214 minutes against an expectation of ~4,700.",
      "Twelve consecutive heartbeat timeouts from the sole collector.",
      "Third silent gap exceeding one hour in the last 90 days.",
    ],
    estimatedSavings: { amount: 0, currency: "EUR" },
    decisions: [],
  },
];

const GENERATED_SPECS: Array<{
  title: string;
  category: string;
  problem: string;
  reasoning: string;
  solution: string;
  risk: string;
  mitigation: string;
}> = [
  {
    title: "Batch escalation notifications to reduce channel noise",
    category: "Workflow",
    problem:
      "Every escalation posts individually to the on-call channel, producing bursts of up to 40 messages during an incident.",
    reasoning:
      "Acknowledgement time correlates negatively with message volume in the preceding ten minutes (r=-0.61 over 60 incidents).",
    solution:
      "Coalesce escalations for the same process into a single threaded message updated in place, with a hard break for critical severity.",
    risk: "Coalescing could delay visibility of a genuinely distinct second incident.",
    mitigation: "Break the thread whenever the process or severity differs from the open thread.",
  },
  {
    title: "Cache business registry lookups for repeat verifications",
    category: "Efficiency",
    problem:
      "The registry API is called on every onboarding attempt, including retries for the same company number.",
    reasoning:
      "31% of registry calls in the last 30 days were duplicates of a lookup performed within the preceding 24 hours.",
    solution: "Cache successful lookups for 24 hours keyed on company number and jurisdiction.",
    risk: "A company's registry status could change inside the cache window.",
    mitigation: "Bypass the cache for jurisdictions with same-day status change semantics.",
  },
  {
    title: "Split the tier-1 support queue by product area",
    category: "Workflow",
    problem:
      "A single tier-1 queue mixes billing and technical tickets, and escalation rate for billing tickets is 2.4× the technical rate.",
    reasoning:
      "Escalation reason 'requires_ledger_access' accounts for 62% of billing escalations, indicating a routing rather than a skill problem.",
    solution: "Route billing tickets directly to agents with ledger read access.",
    risk: "A narrower queue reduces scheduling flexibility during absences.",
    mitigation: "Keep a shared overflow queue that activates when either queue exceeds 30 minutes of wait.",
  },
  {
    title: "Introduce exponential backoff on carrier gateway retries",
    category: "Reliability",
    problem:
      "Carrier dispatch retries fire at a fixed one-second interval, producing retry storms during provider degradation.",
    reasoning:
      "Retry attempts per failure reached 6.2 against a configured maximum of 3, and retries were 19% of total requests during the last provider incident.",
    solution: "Apply exponential backoff with full jitter, capped at 30 seconds and 5 attempts.",
    risk: "Longer backoff delays dispatch for shipments that would have succeeded on the second attempt.",
    mitigation: "Keep the first retry immediate; apply backoff only from the second attempt onward.",
  },
  {
    title: "Precompute usage aggregates for the billing run",
    category: "Efficiency",
    problem:
      "Usage aggregation runs inside the invoicing window and accounts for 27% of the end-to-end duration.",
    reasoning:
      "Aggregation reads the same immutable usage records each cycle; only the final partial day changes.",
    solution: "Materialise daily aggregates continuously and aggregate only the current partial day at run time.",
    risk: "Late-arriving usage records would not be reflected in the materialised aggregate.",
    mitigation: "Re-materialise the trailing 48 hours on each run to absorb late arrivals.",
  },
  {
    title: "Add a circuit breaker in front of the tax engine",
    category: "Reliability",
    problem:
      "Tax engine timeouts propagate directly into invoice failures rather than degrading gracefully.",
    reasoning:
      "During the last provider degradation, 940 invoices failed outright where a cached rate would have been acceptable for 91% of them.",
    solution:
      "Open a breaker after 5 consecutive timeouts and fall back to the last known good rate for standard jurisdictions.",
    risk: "A stale rate could be applied if a rate change coincides with an outage.",
    mitigation: "Never fall back for jurisdictions with a rate change inside the last 30 days; fail those explicitly.",
  },
  {
    title: "Shard the order events topic by warehouse",
    category: "Capacity",
    problem: "A single partition key concentrates 61% of order events on one partition during regional peaks.",
    reasoning:
      "Consumer lag on that partition reached 42 seconds while sibling partitions stayed under 1 second.",
    solution: "Include warehouse id in the partition key to distribute load evenly.",
    risk: "Changing the key breaks per-order ordering guarantees across the migration boundary.",
    mitigation: "Run both topics through one billing cycle and cut over at a quiet window.",
  },
  {
    title: "Deprecate the synchronous fraud screen for low-risk traffic",
    category: "Latency",
    problem:
      "Every transaction passes through a synchronous fraud screen, adding 52ms even for traffic scored as low risk.",
    reasoning:
      "94% of screened transactions score below the intervention threshold, and no intervention has been triggered below that score in 90 days.",
    solution: "Screen low-risk traffic asynchronously and keep the synchronous path for scores above the threshold.",
    risk: "A scoring model drift could route genuinely risky traffic down the asynchronous path.",
    mitigation: "Monitor post-hoc intervention rate on the asynchronous path and revert automatically above 0.1%.",
  },
  {
    title: "Consolidate duplicate Slack and Teams alert routes",
    category: "Workflow",
    problem: "The same alerts are delivered to both Slack and Microsoft Teams, doubling notification volume.",
    reasoning:
      "78% of alerts in the last 30 days were delivered twice; acknowledgement happened in Slack in 96% of those cases.",
    solution: "Route operational alerts to Slack only, and keep Teams for executive summaries.",
    risk: "Teams-only users would lose direct visibility of operational alerts.",
    mitigation: "Audit the Teams audience first and migrate the four affected users to the Slack channel.",
  },
  {
    title: "Enforce a statement timeout on analytical reads",
    category: "Reliability",
    problem: "Analytical queries against the ledger replica occasionally run for minutes and hold shared locks.",
    reasoning:
      "Two transactions exceeded the 30-second advisory threshold during the current contention window, the longest running 4m 12s.",
    solution: "Set a 30-second statement timeout on the analytical role and route long reports to the warehouse.",
    risk: "Existing reports that legitimately exceed 30 seconds would start failing.",
    mitigation: "Inventory current report runtimes and migrate the seven that exceed the limit before enforcing it.",
  },
  {
    title: "Warm the token cache ahead of the daily peak",
    category: "Latency",
    problem: "Token cache hit rate drops to 41% at the start of the morning peak, adding tokenisation latency.",
    reasoning:
      "Cache eviction during the overnight quiet period removes entries that are requested again within minutes of peak onset.",
    solution: "Pre-warm the cache with the top 50,000 tokens by recent use, thirty minutes before peak.",
    risk: "Pre-warming consumes cache capacity that may be needed for live traffic.",
    mitigation: "Size the warm set to 60% of capacity and let live traffic evict it naturally.",
  },
];

const IMPACT_MIX: Array<[ImpactLevel, number]> = [
  ["high", 3],
  ["medium", 5],
  ["low", 2],
];
const EFFORT_MIX: Array<[EffortLevel, number]> = [
  ["low", 4],
  ["medium", 4],
  ["high", 2],
];
const RISK_MIX: Array<[Severity, number]> = [
  ["low", 5],
  ["medium", 3],
  ["high", 1],
];
const STATUS_MIX: Array<[RecommendationStatus, number]> = [
  ["proposed", 5],
  ["under-review", 2],
  ["approved", 2],
  ["rejected", 1],
  ["implemented", 1],
];

const OBSERVABLE = PROCESS_BLUEPRINTS.filter((bp) => bp.status !== "unknown");

function buildGenerated(index: number): Recommendation {
  const spec = GENERATED_SPECS[index % GENERATED_SPECS.length];
  const bp = OBSERVABLE[(index * 4 + 3) % OBSERVABLE.length];
  const impact = rng.weighted(IMPACT_MIX);
  const effort = rng.weighted(EFFORT_MIX);
  const risk = rng.weighted(RISK_MIX);
  const status = rng.weighted(STATUS_MIX);
  const confidence = Math.round(rng.float(0.63, 0.94) * 100) / 100;
  const low = rng.int(6, 24);
  const id = `rec_gen_${index + 1}`;
  const createdAt = REFERENCE_NOW - rng.int(2, 340) * HOUR;

  return {
    id,
    title: spec.title,
    status,
    impact,
    effort,
    risk,
    confidence,
    improvementRange: [low, low + rng.int(5, 16)],
    processId: bp.id,
    processName: bp.name,
    createdAt,
    category: spec.category,
    problem: spec.problem,
    reasoning: spec.reasoning,
    proposedSolution: spec.solution,
    implementationSteps: [
      {
        order: 1,
        title: "Validate the measurement",
        detail: "Reproduce the reported figures against the raw event stream before committing engineering time.",
        owner: bp.ownerTeam,
        estimate: "0.5 days",
      },
      {
        order: 2,
        title: "Implement behind a flag",
        detail: spec.solution,
        owner: bp.ownerTeam,
        estimate: effort === "high" ? "8 days" : effort === "medium" ? "4 days" : "1 day",
      },
      {
        order: 3,
        title: "Measure and hold",
        detail: "Hold the change for one full cycle and compare against the pre-change baseline before removing the flag.",
        owner: bp.ownerTeam,
        estimate: "2 days",
      },
    ],
    projectedMetrics: [
      {
        key: "duration",
        label: "Average duration",
        unit: "ms",
        current: bp.avgDurationMs,
        projected: Math.round(bp.avgDurationMs * (1 - low / 100)),
        uncertainty: Math.round(bp.avgDurationMs * 0.07),
        polarity: "lower-is-better",
      },
      {
        key: "error-rate",
        label: "Error rate",
        unit: "percent",
        current: bp.errorRatePct,
        projected: Math.round(bp.errorRatePct * 0.7 * 100) / 100,
        uncertainty: Math.round(bp.errorRatePct * 0.18 * 100) / 100,
        polarity: "lower-is-better",
      },
      {
        key: "sla",
        label: "SLA compliance",
        unit: "percent",
        current: bp.slaCompliancePct,
        projected: Math.min(99.9, Math.round((bp.slaCompliancePct + low / 6) * 10) / 10),
        uncertainty: 0.9,
        polarity: "higher-is-better",
      },
    ],
    risks: [
      {
        id: `${id}_risk_1`,
        statement: spec.risk,
        likelihood: risk,
        mitigation: spec.mitigation,
      },
    ],
    evidenceSignalIds: [],
    evidenceStatements: [spec.reasoning],
    estimatedSavings: {
      amount: impact === "high" ? rng.int(11, 34) * 1000 : impact === "medium" ? rng.int(3, 11) * 1000 : rng.int(400, 2800),
      currency: "EUR",
    },
    decisions:
      status === "approved" || status === "implemented"
        ? [
            {
              at: createdAt + 4 * HOUR,
              by: "marta.ribeiro@acme.com",
              action: "approved",
              note: "Evidence holds up against the raw stream. Approved for the next window.",
            },
          ]
        : status === "rejected"
          ? [
              {
                at: createdAt + 6 * HOUR,
                by: "daniel.okoye@acme.com",
                action: "rejected",
                note: "Correlation is real but the projected gain does not justify the coordination cost this quarter.",
              },
            ]
          : [],
  };
}

export const RECOMMENDATIONS: Recommendation[] = [
  ...AUTHORED,
  ...Array.from({ length: 11 }, (_, i) => buildGenerated(i)),
];

export const RECOMMENDATION_BY_ID = new Map(RECOMMENDATIONS.map((r) => [r.id, r]));
