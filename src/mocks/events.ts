import { REFERENCE_NOW } from "@/lib/constants";
import type {
  EventSeverity,
  EventSource,
  EventStatus,
  OperationalEvent,
} from "@/types/event";
import { PROCESS_BLUEPRINTS } from "./processes";
import { createRandom } from "./random";

const rng = createRandom(90210);

interface EventTemplate {
  type: string;
  source: EventSource;
  message: string;
  baseDurationMs: number;
  payload: (ctx: { id: string; amount: number; account: string }) => Record<string, unknown>;
}

const TEMPLATES: Record<string, EventTemplate[]> = {
  proc_payment_processing: [
    {
      type: "payment.authorized",
      source: "Stripe",
      message: "Card authorisation succeeded",
      baseDurationMs: 420,
      payload: ({ id, amount, account }) => ({
        payment_intent: `pi_${id}`,
        amount_minor: amount,
        currency: "eur",
        account_id: account,
        payment_method: { type: "card", brand: "visa", last4: "4242", country: "PT" },
        risk: { score: 12, level: "normal" },
        acquirer: { name: "Adyen", response_code: "00", rtt_ms: 268 },
      }),
    },
    {
      type: "payment.captured",
      source: "Stripe",
      message: "Funds captured against authorisation",
      baseDurationMs: 180,
      payload: ({ id, amount }) => ({
        payment_intent: `pi_${id}`,
        captured_minor: amount,
        currency: "eur",
        settlement_date: "2026-08-16",
      }),
    },
    {
      type: "payment.declined",
      source: "Stripe",
      message: "Issuer declined the authorisation",
      baseDurationMs: 610,
      payload: ({ id, account }) => ({
        payment_intent: `pi_${id}`,
        account_id: account,
        decline_code: "insufficient_funds",
        network_advice: "do_not_retry",
        retry_scheduled: false,
      }),
    },
    {
      type: "ledger.write",
      source: "PostgreSQL",
      message: "Ledger entry committed",
      baseDurationMs: 164,
      payload: ({ id, amount }) => ({
        relation: "public.ledger_entries",
        operation: "INSERT",
        rows: 2,
        txn_id: `txn_${id}`,
        amount_minor: amount,
        lock_wait_ms: 71,
        commit_lsn: "3F/A2B41C08",
      }),
    },
    {
      type: "payment.3ds_challenge",
      source: "Stripe",
      message: "3-D Secure challenge issued to cardholder",
      baseDurationMs: 2140,
      payload: ({ id }) => ({
        payment_intent: `pi_${id}`,
        version: "2.2.0",
        challenge_type: "otp_sms",
        issuer_response: "challenge_required",
      }),
    },
  ],
  proc_order_fulfillment: [
    {
      type: "order.created",
      source: "Internal API",
      message: "Order accepted from storefront",
      baseDurationMs: 124,
      payload: ({ id, amount, account }) => ({
        order_id: `ord_${id}`,
        account_id: account,
        line_items: 3,
        total_minor: amount,
        currency: "eur",
        channel: "web",
        warehouse: "LIS-01",
      }),
    },
    {
      type: "inventory.reserved",
      source: "Internal API",
      message: "Stock reserved across warehouses",
      baseDurationMs: 562,
      payload: ({ id }) => ({
        order_id: `ord_${id}`,
        reservations: [
          { sku: "ACM-2210-BLK", qty: 2, warehouse: "LIS-01" },
          { sku: "ACM-1180-SLV", qty: 1, warehouse: "MAD-02" },
        ],
        partial: false,
      }),
    },
    {
      type: "inventory.backordered",
      source: "Internal API",
      message: "Insufficient stock, item moved to backorder queue",
      baseDurationMs: 340,
      payload: ({ id }) => ({
        order_id: `ord_${id}`,
        sku: "ACM-4420-GRN",
        requested: 4,
        available: 1,
        expected_restock: "2026-08-19",
      }),
    },
    {
      type: "shipment.dispatched",
      source: "Internal API",
      message: "Carrier collected shipment",
      baseDurationMs: 288,
      payload: ({ id }) => ({
        order_id: `ord_${id}`,
        carrier: "DHL Express",
        tracking: `JD${rng.hex(10).toUpperCase()}`,
        service_level: "next_day",
      }),
    },
    {
      type: "order.completed",
      source: "Internal API",
      message: "Order lifecycle closed",
      baseDurationMs: 42,
      payload: ({ id }) => ({ order_id: `ord_${id}`, final_state: "completed", elapsed_ms: 3120 }),
    },
  ],
  proc_invoice_generation: [
    {
      type: "invoice.rendered",
      source: "Internal API",
      message: "Invoice PDF rendered",
      baseDurationMs: 768,
      payload: ({ id, amount, account }) => ({
        invoice_id: `inv_${id}`,
        account_id: account,
        line_items: 14,
        total_minor: amount,
        template: "eu-vat-standard-v3",
        render_ms: 768,
        bytes: 184_320,
      }),
    },
    {
      type: "invoice.queued",
      source: "Kafka",
      message: "Render job enqueued",
      baseDurationMs: 12,
      payload: ({ id }) => ({
        topic: "billing.render",
        partition: 3,
        offset: 88_142_991,
        invoice_id: `inv_${id}`,
        queue_depth: 4180,
      }),
    },
    {
      type: "invoice.delivery_failed",
      source: "Internal API",
      message: "Invoice delivery rejected by recipient mail server",
      baseDurationMs: 1_940,
      payload: ({ id }) => ({
        invoice_id: `inv_${id}`,
        smtp_code: 550,
        reason: "mailbox unavailable",
        retry_in_s: 900,
      }),
    },
  ],
  proc_customer_onboarding: [
    {
      type: "account.created",
      source: "Internal API",
      message: "Business account provisioned",
      baseDurationMs: 940,
      payload: ({ account }) => ({
        account_id: account,
        plan: "business",
        seats: 12,
        region: "eu-west-1",
        source: "self_serve",
      }),
    },
    {
      type: "identity.check_passed",
      source: "Internal API",
      message: "Business registry check returned a match",
      baseDurationMs: 5_680,
      payload: ({ account }) => ({
        account_id: account,
        registry: "PT-RCBE",
        match_confidence: 0.97,
        directors_verified: 2,
      }),
    },
    {
      type: "workspace.seeded",
      source: "Internal API",
      message: "Default workspace content created",
      baseDurationMs: 2_240,
      payload: ({ account }) => ({ account_id: account, templates: 6, integrations_suggested: 4 }),
    },
  ],
  proc_support_resolution: [
    {
      type: "ticket.created",
      source: "Jira",
      message: "Support ticket opened",
      baseDurationMs: 210,
      payload: ({ id, account }) => ({
        ticket: `SUP-${id.slice(0, 5).toUpperCase()}`,
        account_id: account,
        channel: "in_app_chat",
        priority: "P2",
        queue: "billing",
      }),
    },
    {
      type: "ticket.escalated",
      source: "Jira",
      message: "Ticket escalated to Tier 2",
      baseDurationMs: 180,
      payload: ({ id }) => ({
        ticket: `SUP-${id.slice(0, 5).toUpperCase()}`,
        from_tier: 1,
        to_tier: 2,
        reason: "requires_ledger_access",
        sla_remaining_min: 92,
      }),
    },
    {
      type: "ticket.resolved",
      source: "Jira",
      message: "Ticket resolved and closed",
      baseDurationMs: 160,
      payload: ({ id }) => ({
        ticket: `SUP-${id.slice(0, 5).toUpperCase()}`,
        resolution: "explained_and_credited",
        handle_time_min: 74,
        csat_requested: true,
      }),
    },
    {
      type: "notification.sent",
      source: "Slack",
      message: "Escalation posted to on-call channel",
      baseDurationMs: 88,
      payload: ({ id }) => ({
        channel: "#ops-escalations",
        ticket: `SUP-${id.slice(0, 5).toUpperCase()}`,
        mentions: ["@payments-oncall"],
      }),
    },
  ],
  proc_refund_handling: [
    {
      type: "refund.requested",
      source: "Internal API",
      message: "Refund requested by customer",
      baseDurationMs: 96,
      payload: ({ id, amount, account }) => ({
        refund_id: `re_${id}`,
        account_id: account,
        amount_minor: amount,
        reason: "item_not_as_described",
        original_payment: `pi_${rng.hex(12)}`,
      }),
    },
    {
      type: "refund.executed",
      source: "Stripe",
      message: "Refund submitted to acquirer",
      baseDurationMs: 512,
      payload: ({ id, amount }) => ({
        refund_id: `re_${id}`,
        amount_minor: amount,
        currency: "eur",
        expected_arrival: "2026-08-19",
      }),
    },
    {
      type: "refund.manual_review",
      source: "Internal API",
      message: "Refund routed to manual review over threshold",
      baseDurationMs: 620,
      payload: ({ id, amount }) => ({
        refund_id: `re_${id}`,
        amount_minor: amount,
        threshold_minor: 50_000,
        reviewer_queue: "finance-ops",
      }),
    },
  ],
  proc_subscription_renewal: [
    {
      type: "subscription.renewed",
      source: "Stripe",
      message: "Recurring charge succeeded",
      baseDurationMs: 380,
      payload: ({ id, amount, account }) => ({
        subscription: `sub_${id}`,
        account_id: account,
        amount_minor: amount,
        period_end: "2026-09-14",
        proration: false,
      }),
    },
    {
      type: "subscription.dunning_started",
      source: "Stripe",
      message: "Charge declined, dunning sequence started",
      baseDurationMs: 440,
      payload: ({ id }) => ({
        subscription: `sub_${id}`,
        attempt: 1,
        next_attempt_in_h: 24,
        decline_code: "expired_card",
        card_updater: "requested",
      }),
    },
  ],
  proc_inventory_replenishment: [
    {
      type: "purchase_order.created",
      source: "Internal API",
      message: "Purchase order raised against supplier",
      baseDurationMs: 6_800,
      payload: ({ id }) => ({
        po: `PO-2026-${id.slice(0, 4).toUpperCase()}`,
        supplier: "Nordwind Components GmbH",
        lines: 9,
        total_minor: 4_180_000,
        expected_delivery: "2026-08-27",
      }),
    },
    {
      type: "forecast.computed",
      source: "Internal API",
      message: "Demand forecast recomputed for SKU group",
      baseDurationMs: 15_120,
      payload: () => ({
        sku_group: "ACM-22xx",
        horizon_days: 28,
        model: "seasonal-arima-v6",
        mape: 0.081,
      }),
    },
  ],
  proc_vendor_settlement: [
    {
      type: "payout.batched",
      source: "Internal API",
      message: "Vendor payouts batched for disbursement",
      baseDurationMs: 20_160,
      payload: () => ({
        batch: "PB-2026-0814-A",
        vendors: 214,
        total_minor: 18_420_000,
        currency: "eur",
      }),
    },
    {
      type: "payout.disbursed",
      source: "Internal API",
      message: "Disbursement accepted by banking partner",
      baseDurationMs: 36_480,
      payload: () => ({
        batch: "PB-2026-0814-A",
        rail: "SEPA_INSTANT",
        accepted: 212,
        rejected: 2,
      }),
    },
  ],
  proc_identity_verification: [
    {
      type: "identity.session_started",
      source: "Internal API",
      message: "Verification session opened",
      baseDurationMs: 320,
      payload: ({ account }) => ({ account_id: account, provider: "Onfido", flow: "document+liveness" }),
    },
  ],
};

const REPO_TEMPLATES: EventTemplate[] = [
  {
    type: "deployment.completed",
    source: "GitHub",
    message: "Service deployed to production",
    baseDurationMs: 184_000,
    payload: ({ id }) => ({
      repository: "acme/payments-core",
      sha: rng.hex(7),
      pull_request: 4821,
      author: "daniel.okoye",
      environment: "production",
      duration_s: 184,
      run_id: id,
    }),
  },
  {
    type: "document.updated",
    source: "Notion",
    message: "Runbook updated",
    baseDurationMs: 60,
    payload: () => ({
      page: "Payments · Incident Runbook",
      editor: "marta.ribeiro",
      section: "Ledger contention",
    }),
  },
  {
    type: "channel.alert_posted",
    source: "Microsoft Teams",
    message: "Alert routed to operations channel",
    baseDurationMs: 120,
    payload: () => ({ team: "Operations", channel: "Payments Alerts", severity: "high" }),
  },
  {
    type: "calendar.maintenance_window",
    source: "Google Workspace",
    message: "Scheduled maintenance window opened",
    baseDurationMs: 40,
    payload: () => ({
      window: "2026-08-14T02:00Z/2026-08-14T04:00Z",
      systems: ["PostgreSQL · ledger"],
      approved_by: "hannah.weiss",
    }),
  },
];

const STATUS_MIX: Array<[EventStatus, number]> = [
  ["success", 82],
  ["failure", 6],
  ["retry", 6],
  ["degraded", 4],
  ["timeout", 2],
];

const SEVERITY_BY_STATUS: Record<EventStatus, EventSeverity> = {
  success: "info",
  retry: "notice",
  degraded: "warning",
  timeout: "warning",
  failure: "error",
};

/**
 * Volume is weighted by throughput rather than spread evenly: a stream where
 * Payment Processing and Order Fulfillment dominate is what a real commerce
 * operation looks like, and it makes the busy processes the ones an operator
 * actually has to filter down from.
 */
const PROCESS_WEIGHTS: Array<readonly [(typeof PROCESS_BLUEPRINTS)[number], number]> =
  PROCESS_BLUEPRINTS.map((bp) => [bp, Math.max(1, Math.round(Math.sqrt(bp.throughputPerMin)))] as const);

/** An event plus where its type sits in the process lifecycle, used to order traces. */
interface GeneratedEvent {
  event: OperationalEvent;
  lifecycleRank: number;
}

function buildEvent(index: number): GeneratedEvent {
  const useSystemTemplate = index % 17 === 5;
  const bp = rng.weighted(PROCESS_WEIGHTS);
  const pool = useSystemTemplate ? REPO_TEMPLATES : (TEMPLATES[bp.id] ?? TEMPLATES.proc_payment_processing);
  const template = rng.pick(pool);
  // Templates are declared in lifecycle order, so the index is the rank.
  const lifecycleRank = useSystemTemplate ? 99 : pool.indexOf(template);

  // Events cluster toward the present: an operator almost always wants the tail.
  const ageMs = Math.round(Math.pow(rng.next(), 2.1) * 6 * 3_600_000);
  const timestamp = REFERENCE_NOW - ageMs;

  const status: EventStatus = template.type.includes("failed") || template.type.includes("declined")
    ? "failure"
    : template.type.includes("backordered") || template.type.includes("dunning")
      ? "degraded"
      : rng.weighted(STATUS_MIX);

  const shortId = rng.hex(14);
  const durationMultiplier =
    status === "timeout" ? rng.float(8, 14) : status === "degraded" ? rng.float(1.8, 3.4) : rng.float(0.75, 1.35);

  const correlationId = `cor_${rng.hex(8)}-${rng.hex(4)}`;

  const event: OperationalEvent = {
    id: `evt_${shortId}`,
    timestamp,
    type: template.type,
    source: template.source,
    processId: useSystemTemplate ? bp.id : bp.id,
    processName: bp.name,
    status,
    severity: SEVERITY_BY_STATUS[status],
    durationMs: Math.round(template.baseDurationMs * durationMultiplier),
    correlationId,
    actor: useSystemTemplate ? rng.pick(["daniel.okoye", "marta.ribeiro", "system"]) : undefined,
    message: template.message,
    payload: template.payload({
      id: shortId,
      amount: rng.int(1200, 480_000),
      account: `acct_${rng.hex(10)}`,
    }),
    relatedEventIds: [],
    signalIds: [],
    dependencies: bp.dependencies.slice(0, 2).map((d) => d.name),
  };

  return { event, lifecycleRank };
}

const GENERATED = Array.from({ length: 138 }, (_, i) => buildEvent(i));

const LIFECYCLE_RANK = new Map(GENERATED.map((g) => [g.event.id, g.lifecycleRank]));

const RAW_EVENTS = GENERATED.map((g) => g.event).sort((a, b) => b.timestamp - a.timestamp);

/**
 * Correlation is applied after generation: runs of events in the same process
 * within a short window are stitched into a single correlation id, which is what
 * makes the "related events" panel meaningful rather than decorative.
 */
function correlate(events: OperationalEvent[]): OperationalEvent[] {
  const byProcess = new Map<string, OperationalEvent[]>();
  for (const event of events) {
    if (event.processId === null) continue;
    const list = byProcess.get(event.processId) ?? [];
    list.push(event);
    byProcess.set(event.processId, list);
  }

  for (const list of byProcess.values()) {
    for (let i = 0; i < list.length; i += 3) {
      const group = list.slice(i, i + 3);
      if (group.length < 2) continue;

      /**
       * Timestamps are redistributed across the group in lifecycle order, so a
       * trace reads as an actual run: an order is created before it ships, and
       * completes last. Grouping events without doing this produces traces that
       * look plausible in isolation and nonsensical when opened.
       */
      const stamps = group.map((event) => event.timestamp).sort((a, b) => a - b);
      const inLifecycleOrder = [...group].sort(
        (a, b) => (LIFECYCLE_RANK.get(a.id) ?? 0) - (LIFECYCLE_RANK.get(b.id) ?? 0),
      );
      inLifecycleOrder.forEach((event, position) => {
        event.timestamp = stamps[position];
      });

      const cid = group[0].correlationId;
      const ids = inLifecycleOrder.map((event) => event.id);
      for (const event of group) {
        event.correlationId = cid;
        event.relatedEventIds = ids.filter((id) => id !== event.id);
      }
    }
  }

  // Attach failing payment/ledger events to the signals that reference them.
  for (const event of events) {
    if (event.processId === "proc_payment_processing" && event.status !== "success") {
      event.signalIds = ["sig_pay_latency_drift"];
    }
    if (event.type === "ledger.write" && (event.durationMs ?? 0) > 200) {
      event.signalIds = ["sig_ledger_lock_wait"];
    }
    if (event.processId === "proc_invoice_generation" && event.type === "invoice.queued") {
      event.signalIds = ["sig_invoice_queue_depth"];
    }
  }

  return events;
}

// Re-sorted because correlation redistributes timestamps within each trace.
export const EVENTS: OperationalEvent[] = correlate(RAW_EVENTS).sort(
  (a, b) => b.timestamp - a.timestamp,
);

export const EVENT_BY_ID = new Map(EVENTS.map((e) => [e.id, e]));

export const EVENT_TYPES = Array.from(new Set(EVENTS.map((e) => e.type))).sort();

export const EVENT_SOURCES = Array.from(new Set(EVENTS.map((e) => e.source))).sort() as EventSource[];
