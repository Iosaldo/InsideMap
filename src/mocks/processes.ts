import { REFERENCE_NOW, healthToStatus } from "@/lib/constants";
import type { HealthStatus, Metric, TimeSeriesPoint } from "@/types/common";
import type {
  ProcessDetail,
  ProcessEdgeData,
  ProcessGraph,
  ProcessNodeData,
  ProcessStage,
  ProcessSummary,
} from "@/types/process";
import { buildSeries, createRandom, roundSeries } from "./random";

interface NodeBlueprint {
  id: string;
  label: string;
  stage: ProcessStage;
  col: number;
  row: number;
  external?: boolean;
  /** Multiplier applied to the process baseline latency for this step. */
  weight: number;
}

interface EdgeBlueprint {
  from: string;
  to: string;
  label?: string;
  branchShare?: number;
}

interface ProcessBlueprint {
  id: string;
  name: string;
  slug: string;
  domain: string;
  owner: string;
  ownerTeam: string;
  description: string;
  seed: number;
  status: HealthStatus;
  healthScore: number;
  healthDelta: number;
  throughputPerMin: number;
  avgDurationMs: number;
  errorRatePct: number;
  slaTargetMs: number;
  slaCompliancePct: number;
  /** Degradation applied to the tail of every series; drives the "emerging" story. */
  degradation: number;
  nodes: NodeBlueprint[];
  edges: EdgeBlueprint[];
  dependencies: Array<{
    id: string;
    name: string;
    kind: "database" | "external-api" | "internal-service" | "queue" | "cache";
    status: HealthStatus;
    latencyMs: number;
    contributionPct: number;
  }>;
}

const COL = 230;
const ROW = 132;

/**
 * Graph nodes are a fixed size by design, so their dimensions are declared
 * rather than measured. React Flow can then route edges on first paint instead
 * of waiting for a ResizeObserver round-trip — no frame where the graph is a
 * set of disconnected boxes.
 */
export const NODE_WIDTH = 168;
export const NODE_HEIGHT = 92;

export const PROCESS_BLUEPRINTS: ProcessBlueprint[] = [
  {
    id: "proc_order_fulfillment",
    name: "Order Fulfillment",
    slug: "order-fulfillment",
    domain: "Commerce",
    owner: "Marta Ribeiro",
    ownerTeam: "Order Platform",
    description:
      "End-to-end handling of a customer order from checkout confirmation through carrier hand-off. Spans payment authorisation, stock allocation, warehouse picking and shipment dispatch.",
    seed: 1017,
    status: "warning",
    healthScore: 78,
    healthDelta: -4,
    throughputPerMin: 842,
    avgDurationMs: 3120,
    errorRatePct: 0.9,
    slaTargetMs: 5000,
    slaCompliancePct: 96.2,
    degradation: 0.22,
    nodes: [
      { id: "n_created", label: "Order Created", stage: "ingest", col: 0, row: 1, weight: 0.04 },
      { id: "n_validate", label: "Validation", stage: "validate", col: 1, row: 1, weight: 0.08 },
      { id: "n_payment", label: "Payment", stage: "authorize", col: 2, row: 1, weight: 0.34, external: true },
      { id: "n_fraud", label: "Fraud Screen", stage: "authorize", col: 2, row: 0, weight: 0.11, external: true },
      { id: "n_inventory", label: "Inventory", stage: "execute", col: 3, row: 1, weight: 0.18 },
      { id: "n_backorder", label: "Backorder Queue", stage: "execute", col: 3, row: 2, weight: 0.05 },
      { id: "n_fulfil", label: "Fulfillment", stage: "execute", col: 4, row: 1, weight: 0.14 },
      { id: "n_ship", label: "Shipping", stage: "settle", col: 5, row: 1, weight: 0.09, external: true },
      { id: "n_notify", label: "Customer Notify", stage: "notify", col: 5, row: 0, weight: 0.03 },
      { id: "n_done", label: "Completed", stage: "complete", col: 6, row: 1, weight: 0.01 },
    ],
    edges: [
      { from: "n_created", to: "n_validate" },
      { from: "n_validate", to: "n_fraud", branchShare: 0.31 },
      { from: "n_validate", to: "n_payment", branchShare: 0.69 },
      { from: "n_fraud", to: "n_payment" },
      { from: "n_payment", to: "n_inventory" },
      { from: "n_inventory", to: "n_backorder", label: "out of stock", branchShare: 0.06 },
      { from: "n_inventory", to: "n_fulfil", branchShare: 0.94 },
      { from: "n_backorder", to: "n_fulfil" },
      { from: "n_fulfil", to: "n_ship" },
      { from: "n_ship", to: "n_notify" },
      { from: "n_ship", to: "n_done" },
      { from: "n_notify", to: "n_done" },
    ],
    dependencies: [
      { id: "dep_stripe", name: "Stripe", kind: "external-api", status: "warning", latencyMs: 412, contributionPct: 34 },
      { id: "dep_pg_orders", name: "PostgreSQL · orders", kind: "database", status: "warning", latencyMs: 78, contributionPct: 19 },
      { id: "dep_wms", name: "Warehouse Service", kind: "internal-service", status: "normal", latencyMs: 145, contributionPct: 16 },
      { id: "dep_carrier", name: "Carrier Gateway", kind: "external-api", status: "normal", latencyMs: 220, contributionPct: 12 },
      { id: "dep_kafka_orders", name: "Kafka · order-events", kind: "queue", status: "normal", latencyMs: 12, contributionPct: 5 },
    ],
  },
  {
    id: "proc_payment_processing",
    name: "Payment Processing",
    slug: "payment-processing",
    domain: "Finance",
    owner: "Daniel Okoye",
    ownerTeam: "Payments Core",
    description:
      "Authorisation, capture and reconciliation of card and wallet payments across all storefronts. Includes 3-D Secure challenge handling and issuer retry orchestration.",
    seed: 2029,
    status: "critical",
    healthScore: 82,
    healthDelta: -9,
    throughputPerMin: 1240,
    avgDurationMs: 420,
    errorRatePct: 1.8,
    slaTargetMs: 800,
    slaCompliancePct: 91.4,
    degradation: 0.46,
    nodes: [
      { id: "p_intent", label: "Payment Intent", stage: "ingest", col: 0, row: 1, weight: 0.06 },
      { id: "p_tokenize", label: "Tokenisation", stage: "validate", col: 1, row: 1, weight: 0.09 },
      { id: "p_risk", label: "Fraud Detection", stage: "validate", col: 1, row: 0, weight: 0.12, external: true },
      { id: "p_auth", label: "Authorisation", stage: "authorize", col: 2, row: 1, weight: 0.38, external: true },
      { id: "p_3ds", label: "3-D Secure", stage: "authorize", col: 2, row: 2, weight: 0.21, external: true },
      { id: "p_capture", label: "Capture", stage: "execute", col: 3, row: 1, weight: 0.16 },
      { id: "p_ledger", label: "Ledger Write", stage: "settle", col: 4, row: 1, weight: 0.14 },
      { id: "p_receipt", label: "Receipt", stage: "notify", col: 4, row: 0, weight: 0.03 },
      { id: "p_settled", label: "Settled", stage: "complete", col: 5, row: 1, weight: 0.01 },
    ],
    edges: [
      { from: "p_intent", to: "p_tokenize" },
      { from: "p_tokenize", to: "p_risk", branchShare: 0.42 },
      { from: "p_tokenize", to: "p_auth", branchShare: 0.58 },
      { from: "p_risk", to: "p_auth" },
      { from: "p_auth", to: "p_3ds", label: "challenge", branchShare: 0.18 },
      { from: "p_auth", to: "p_capture", branchShare: 0.82 },
      { from: "p_3ds", to: "p_capture" },
      { from: "p_capture", to: "p_ledger" },
      { from: "p_ledger", to: "p_receipt" },
      { from: "p_ledger", to: "p_settled" },
      { from: "p_receipt", to: "p_settled" },
    ],
    dependencies: [
      { id: "dep_stripe_p", name: "Stripe", kind: "external-api", status: "warning", latencyMs: 268, contributionPct: 41 },
      { id: "dep_pg_ledger", name: "PostgreSQL · ledger", kind: "database", status: "critical", latencyMs: 164, contributionPct: 27 },
      { id: "dep_fraud", name: "Fraud Detection", kind: "internal-service", status: "normal", latencyMs: 52, contributionPct: 11 },
      { id: "dep_redis_tokens", name: "Redis · token-cache", kind: "cache", status: "normal", latencyMs: 3, contributionPct: 4 },
    ],
  },
  {
    id: "proc_customer_onboarding",
    name: "Customer Onboarding",
    slug: "customer-onboarding",
    domain: "Growth",
    owner: "Sofia Lindqvist",
    ownerTeam: "Activation",
    description:
      "Account creation, identity checks, workspace provisioning and first-run setup for new business customers.",
    seed: 3041,
    status: "normal",
    healthScore: 94,
    healthDelta: 2,
    throughputPerMin: 64,
    avgDurationMs: 18400,
    errorRatePct: 0.4,
    slaTargetMs: 45000,
    slaCompliancePct: 99.1,
    degradation: 0.03,
    nodes: [
      { id: "o_signup", label: "Sign-up", stage: "ingest", col: 0, row: 1, weight: 0.05 },
      { id: "o_verify", label: "Email Verify", stage: "validate", col: 1, row: 1, weight: 0.22 },
      { id: "o_kyb", label: "Business Check", stage: "validate", col: 2, row: 1, weight: 0.31, external: true },
      { id: "o_provision", label: "Provisioning", stage: "execute", col: 3, row: 1, weight: 0.24 },
      { id: "o_seed", label: "Workspace Seed", stage: "execute", col: 3, row: 0, weight: 0.09 },
      { id: "o_welcome", label: "Welcome Sequence", stage: "notify", col: 4, row: 1, weight: 0.07 },
      { id: "o_active", label: "Activated", stage: "complete", col: 5, row: 1, weight: 0.02 },
    ],
    edges: [
      { from: "o_signup", to: "o_verify" },
      { from: "o_verify", to: "o_kyb" },
      { from: "o_kyb", to: "o_provision" },
      { from: "o_provision", to: "o_seed", branchShare: 0.48 },
      { from: "o_provision", to: "o_welcome", branchShare: 0.52 },
      { from: "o_seed", to: "o_welcome" },
      { from: "o_welcome", to: "o_active" },
    ],
    dependencies: [
      { id: "dep_kyb", name: "Companies Registry API", kind: "external-api", status: "normal", latencyMs: 890, contributionPct: 38 },
      { id: "dep_pg_accounts", name: "PostgreSQL · accounts", kind: "database", status: "normal", latencyMs: 41, contributionPct: 14 },
      { id: "dep_mailer", name: "Transactional Mail", kind: "external-api", status: "normal", latencyMs: 310, contributionPct: 9 },
    ],
  },
  {
    id: "proc_support_resolution",
    name: "Support Resolution",
    slug: "support-resolution",
    domain: "Service",
    owner: "Tomás Guerreiro",
    ownerTeam: "Customer Operations",
    description:
      "Triage, routing and resolution of inbound support tickets across email, in-app chat and the partner portal.",
    seed: 4053,
    status: "warning",
    healthScore: 71,
    healthDelta: -6,
    throughputPerMin: 38,
    avgDurationMs: 5_400_000,
    errorRatePct: 2.6,
    slaTargetMs: 14_400_000,
    slaCompliancePct: 88.7,
    degradation: 0.19,
    nodes: [
      { id: "s_intake", label: "Ticket Intake", stage: "ingest", col: 0, row: 1, weight: 0.03 },
      { id: "s_classify", label: "Classification", stage: "validate", col: 1, row: 1, weight: 0.06 },
      { id: "s_route", label: "Routing", stage: "validate", col: 2, row: 1, weight: 0.08 },
      { id: "s_tier1", label: "Tier 1", stage: "execute", col: 3, row: 0, weight: 0.31 },
      { id: "s_tier2", label: "Tier 2", stage: "execute", col: 3, row: 2, weight: 0.42 },
      { id: "s_resolve", label: "Resolution", stage: "settle", col: 4, row: 1, weight: 0.07 },
      { id: "s_csat", label: "CSAT Request", stage: "notify", col: 5, row: 1, weight: 0.02 },
      { id: "s_closed", label: "Closed", stage: "complete", col: 6, row: 1, weight: 0.01 },
    ],
    edges: [
      { from: "s_intake", to: "s_classify" },
      { from: "s_classify", to: "s_route" },
      { from: "s_route", to: "s_tier1", branchShare: 0.72 },
      { from: "s_route", to: "s_tier2", label: "escalated", branchShare: 0.28 },
      { from: "s_tier1", to: "s_tier2", label: "escalated", branchShare: 0.14 },
      { from: "s_tier1", to: "s_resolve", branchShare: 0.86 },
      { from: "s_tier2", to: "s_resolve" },
      { from: "s_resolve", to: "s_csat" },
      { from: "s_csat", to: "s_closed" },
    ],
    dependencies: [
      { id: "dep_jira", name: "Jira Service Management", kind: "external-api", status: "warning", latencyMs: 640, contributionPct: 29 },
      { id: "dep_slack_s", name: "Slack", kind: "external-api", status: "normal", latencyMs: 180, contributionPct: 8 },
      { id: "dep_kb", name: "Knowledge Base Index", kind: "internal-service", status: "warning", latencyMs: 320, contributionPct: 17 },
    ],
  },
  {
    id: "proc_invoice_generation",
    name: "Invoice Generation",
    slug: "invoice-generation",
    domain: "Finance",
    owner: "Hannah Weiss",
    ownerTeam: "Billing",
    description:
      "Nightly and on-demand generation of customer invoices, including tax determination, PDF rendering and delivery.",
    seed: 5067,
    status: "warning",
    healthScore: 74,
    healthDelta: -11,
    throughputPerMin: 210,
    avgDurationMs: 2260,
    errorRatePct: 1.2,
    slaTargetMs: 3000,
    slaCompliancePct: 93.8,
    degradation: 0.31,
    nodes: [
      { id: "i_trigger", label: "Billing Trigger", stage: "ingest", col: 0, row: 1, weight: 0.02 },
      { id: "i_usage", label: "Usage Aggregation", stage: "validate", col: 1, row: 1, weight: 0.27 },
      { id: "i_tax", label: "Tax Determination", stage: "validate", col: 2, row: 1, weight: 0.19, external: true },
      { id: "i_render", label: "PDF Rendering", stage: "execute", col: 3, row: 1, weight: 0.34 },
      { id: "i_post", label: "Ledger Posting", stage: "settle", col: 4, row: 1, weight: 0.11 },
      { id: "i_deliver", label: "Delivery", stage: "notify", col: 5, row: 1, weight: 0.06 },
      { id: "i_issued", label: "Issued", stage: "complete", col: 6, row: 1, weight: 0.01 },
    ],
    edges: [
      { from: "i_trigger", to: "i_usage" },
      { from: "i_usage", to: "i_tax" },
      { from: "i_tax", to: "i_render" },
      { from: "i_render", to: "i_post" },
      { from: "i_post", to: "i_deliver" },
      { from: "i_deliver", to: "i_issued" },
    ],
    dependencies: [
      { id: "dep_pg_billing", name: "PostgreSQL · billing", kind: "database", status: "warning", latencyMs: 210, contributionPct: 33 },
      { id: "dep_tax", name: "Tax Engine", kind: "external-api", status: "normal", latencyMs: 380, contributionPct: 18 },
      { id: "dep_render", name: "Render Workers", kind: "internal-service", status: "warning", latencyMs: 720, contributionPct: 31 },
    ],
  },
  {
    id: "proc_inventory_replenishment",
    name: "Inventory Replenishment",
    slug: "inventory-replenishment",
    domain: "Supply Chain",
    owner: "Ravi Anand",
    ownerTeam: "Supply Planning",
    description:
      "Demand forecasting, purchase order creation and supplier confirmation for warehouse stock replenishment.",
    seed: 6079,
    status: "normal",
    healthScore: 89,
    healthDelta: 1,
    throughputPerMin: 12,
    avgDurationMs: 42_000,
    errorRatePct: 0.7,
    slaTargetMs: 120_000,
    slaCompliancePct: 98.4,
    degradation: 0.05,
    nodes: [
      { id: "r_signal", label: "Stock Signal", stage: "ingest", col: 0, row: 1, weight: 0.04 },
      { id: "r_forecast", label: "Demand Forecast", stage: "validate", col: 1, row: 1, weight: 0.36 },
      { id: "r_approve", label: "Buyer Approval", stage: "authorize", col: 2, row: 1, weight: 0.28 },
      { id: "r_po", label: "PO Creation", stage: "execute", col: 3, row: 1, weight: 0.16 },
      { id: "r_supplier", label: "Supplier Confirm", stage: "settle", col: 4, row: 1, weight: 0.14, external: true },
      { id: "r_done", label: "Scheduled", stage: "complete", col: 5, row: 1, weight: 0.02 },
    ],
    edges: [
      { from: "r_signal", to: "r_forecast" },
      { from: "r_forecast", to: "r_approve" },
      { from: "r_approve", to: "r_po" },
      { from: "r_po", to: "r_supplier" },
      { from: "r_supplier", to: "r_done" },
    ],
    dependencies: [
      { id: "dep_forecast", name: "Forecast Service", kind: "internal-service", status: "normal", latencyMs: 1400, contributionPct: 36 },
      { id: "dep_edi", name: "Supplier EDI Gateway", kind: "external-api", status: "normal", latencyMs: 2100, contributionPct: 22 },
    ],
  },
  {
    id: "proc_refund_handling",
    name: "Refund Handling",
    slug: "refund-handling",
    domain: "Finance",
    owner: "Daniel Okoye",
    ownerTeam: "Payments Core",
    description:
      "Customer-initiated and agent-initiated refunds, including eligibility checks, partial refunds and chargeback pre-emption.",
    seed: 7083,
    status: "warning",
    healthScore: 76,
    healthDelta: -3,
    throughputPerMin: 96,
    avgDurationMs: 1840,
    errorRatePct: 2.1,
    slaTargetMs: 2500,
    slaCompliancePct: 94.6,
    degradation: 0.16,
    nodes: [
      { id: "f_request", label: "Refund Request", stage: "ingest", col: 0, row: 1, weight: 0.05 },
      { id: "f_eligible", label: "Eligibility", stage: "validate", col: 1, row: 1, weight: 0.18 },
      { id: "f_approve", label: "Approval", stage: "authorize", col: 2, row: 1, weight: 0.22 },
      { id: "f_manual", label: "Manual Review", stage: "authorize", col: 2, row: 0, weight: 0.34 },
      { id: "f_execute", label: "Refund Execution", stage: "execute", col: 3, row: 1, weight: 0.27, external: true },
      { id: "f_ledger", label: "Ledger Adjustment", stage: "settle", col: 4, row: 1, weight: 0.12 },
      { id: "f_done", label: "Refunded", stage: "complete", col: 5, row: 1, weight: 0.02 },
    ],
    edges: [
      { from: "f_request", to: "f_eligible" },
      { from: "f_eligible", to: "f_manual", label: "over threshold", branchShare: 0.21 },
      { from: "f_eligible", to: "f_approve", branchShare: 0.79 },
      { from: "f_manual", to: "f_approve" },
      { from: "f_approve", to: "f_execute" },
      { from: "f_execute", to: "f_ledger" },
      { from: "f_ledger", to: "f_done" },
    ],
    dependencies: [
      { id: "dep_stripe_r", name: "Stripe", kind: "external-api", status: "warning", latencyMs: 320, contributionPct: 35 },
      { id: "dep_pg_ledger_r", name: "PostgreSQL · ledger", kind: "database", status: "critical", latencyMs: 158, contributionPct: 24 },
    ],
  },
  {
    id: "proc_vendor_settlement",
    name: "Vendor Settlement",
    slug: "vendor-settlement",
    domain: "Finance",
    owner: "Hannah Weiss",
    ownerTeam: "Billing",
    description:
      "Marketplace payout calculation and disbursement to vendors, including commission netting and payout batching.",
    seed: 8091,
    status: "normal",
    healthScore: 91,
    healthDelta: 0,
    throughputPerMin: 8,
    avgDurationMs: 96_000,
    errorRatePct: 0.3,
    slaTargetMs: 300_000,
    slaCompliancePct: 99.6,
    degradation: 0.02,
    nodes: [
      { id: "v_close", label: "Period Close", stage: "ingest", col: 0, row: 1, weight: 0.06 },
      { id: "v_net", label: "Commission Netting", stage: "validate", col: 1, row: 1, weight: 0.28 },
      { id: "v_batch", label: "Payout Batching", stage: "execute", col: 2, row: 1, weight: 0.21 },
      { id: "v_disburse", label: "Disbursement", stage: "settle", col: 3, row: 1, weight: 0.38, external: true },
      { id: "v_statement", label: "Statement", stage: "notify", col: 4, row: 1, weight: 0.05 },
      { id: "v_done", label: "Settled", stage: "complete", col: 5, row: 1, weight: 0.02 },
    ],
    edges: [
      { from: "v_close", to: "v_net" },
      { from: "v_net", to: "v_batch" },
      { from: "v_batch", to: "v_disburse" },
      { from: "v_disburse", to: "v_statement" },
      { from: "v_statement", to: "v_done" },
    ],
    dependencies: [
      { id: "dep_bank", name: "Banking Partner API", kind: "external-api", status: "normal", latencyMs: 1800, contributionPct: 42 },
      { id: "dep_pg_payouts", name: "PostgreSQL · payouts", kind: "database", status: "normal", latencyMs: 62, contributionPct: 13 },
    ],
  },
  {
    id: "proc_identity_verification",
    name: "Identity Verification",
    slug: "identity-verification",
    domain: "Compliance",
    owner: "Sofia Lindqvist",
    ownerTeam: "Trust & Safety",
    description:
      "Document capture, liveness checks and sanctions screening for regulated customer onboarding flows.",
    seed: 9103,
    status: "unknown",
    healthScore: 0,
    healthDelta: 0,
    throughputPerMin: 22,
    avgDurationMs: 0,
    errorRatePct: 0,
    slaTargetMs: 60_000,
    slaCompliancePct: 0,
    degradation: 0,
    nodes: [
      { id: "d_capture", label: "Document Capture", stage: "ingest", col: 0, row: 1, weight: 0.14 },
      { id: "d_liveness", label: "Liveness Check", stage: "validate", col: 1, row: 1, weight: 0.29, external: true },
      { id: "d_sanctions", label: "Sanctions Screen", stage: "validate", col: 2, row: 1, weight: 0.33, external: true },
      { id: "d_decision", label: "Decision", stage: "authorize", col: 3, row: 1, weight: 0.18 },
      { id: "d_done", label: "Verified", stage: "complete", col: 4, row: 1, weight: 0.06 },
    ],
    edges: [
      { from: "d_capture", to: "d_liveness" },
      { from: "d_liveness", to: "d_sanctions" },
      { from: "d_sanctions", to: "d_decision" },
      { from: "d_decision", to: "d_done" },
    ],
    dependencies: [
      { id: "dep_idv", name: "IDV Provider", kind: "external-api", status: "unknown", latencyMs: 0, contributionPct: 0 },
    ],
  },
  {
    id: "proc_subscription_renewal",
    name: "Subscription Renewal",
    slug: "subscription-renewal",
    domain: "Revenue",
    owner: "Marta Ribeiro",
    ownerTeam: "Billing",
    description:
      "Scheduled renewal of recurring plans including dunning, card-updater retries and involuntary churn prevention.",
    seed: 10117,
    status: "normal",
    healthScore: 93,
    healthDelta: 3,
    throughputPerMin: 154,
    avgDurationMs: 980,
    errorRatePct: 0.6,
    slaTargetMs: 2000,
    slaCompliancePct: 99.2,
    degradation: 0.04,
    nodes: [
      { id: "u_due", label: "Renewal Due", stage: "ingest", col: 0, row: 1, weight: 0.03 },
      { id: "u_price", label: "Price Resolution", stage: "validate", col: 1, row: 1, weight: 0.16 },
      { id: "u_charge", label: "Charge", stage: "authorize", col: 2, row: 1, weight: 0.42, external: true },
      { id: "u_dunning", label: "Dunning", stage: "execute", col: 3, row: 0, weight: 0.22 },
      { id: "u_extend", label: "Term Extension", stage: "settle", col: 3, row: 1, weight: 0.13 },
      { id: "u_done", label: "Renewed", stage: "complete", col: 4, row: 1, weight: 0.04 },
    ],
    edges: [
      { from: "u_due", to: "u_price" },
      { from: "u_price", to: "u_charge" },
      { from: "u_charge", to: "u_dunning", label: "declined", branchShare: 0.08 },
      { from: "u_charge", to: "u_extend", branchShare: 0.92 },
      { from: "u_dunning", to: "u_extend" },
      { from: "u_extend", to: "u_done" },
    ],
    dependencies: [
      { id: "dep_stripe_u", name: "Stripe", kind: "external-api", status: "warning", latencyMs: 240, contributionPct: 44 },
      { id: "dep_pg_subs", name: "PostgreSQL · subscriptions", kind: "database", status: "normal", latencyMs: 38, contributionPct: 12 },
    ],
  },
];

const STAGE_LABEL: Record<ProcessStage, string> = {
  ingest: "Ingest",
  validate: "Validate",
  authorize: "Authorize",
  execute: "Execute",
  settle: "Settle",
  notify: "Notify",
  complete: "Complete",
};

/**
 * Node status is derived from the blueprint rather than declared per node, so a
 * process can never show a green graph while its header says critical.
 */
function deriveNodeStatus(
  bp: ProcessBlueprint,
  node: NodeBlueprint,
  index: number,
): HealthStatus {
  if (bp.status === "unknown") return "unknown";
  const isHeaviest = bp.nodes.every((n) => n.weight <= node.weight);
  const isSecondHeaviest =
    !isHeaviest &&
    bp.nodes.filter((n) => n.weight > node.weight).length === 1 &&
    bp.degradation > 0.15;

  if (bp.status === "critical" && isHeaviest) return "critical";
  if (bp.status === "critical" && isSecondHeaviest) return "warning";
  if (bp.status === "warning" && isHeaviest) return "warning";
  if (bp.degradation > 0.25 && isSecondHeaviest) return "warning";
  return index % 7 === 3 && bp.degradation > 0.3 ? "warning" : "normal";
}

export function buildProcessGraph(bp: ProcessBlueprint): ProcessGraph {
  const rng = createRandom(bp.seed + 777);

  const nodes = bp.nodes.map((node, index) => {
    const status = deriveNodeStatus(bp, node, index);
    const latencyMs = bp.status === "unknown" ? 0 : Math.round(bp.avgDurationMs * node.weight);
    const errorRatePct =
      bp.status === "unknown"
        ? 0
        : Math.round(bp.errorRatePct * (status === "critical" ? 2.4 : status === "warning" ? 1.6 : 0.5) * 100) /
          100;
    const healthScore =
      bp.status === "unknown"
        ? 0
        : Math.max(
            32,
            Math.min(
              99,
              Math.round(bp.healthScore + (status === "critical" ? -24 : status === "warning" ? -11 : 8) + rng.int(-3, 3)),
            ),
          );

    const data: ProcessNodeData = {
      nodeId: node.id,
      label: node.label,
      stage: node.stage,
      status,
      healthScore,
      latencyMs,
      errorRatePct,
      throughputPerMin: Math.round(bp.throughputPerMin * rng.float(0.92, 1)),
      external: node.external,
      signalCount: status === "critical" ? 2 : status === "warning" ? 1 : 0,
    };

    return {
      id: node.id,
      type: "processNode" as const,
      position: { x: node.col * COL, y: node.row * ROW },
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
      data,
    };
  });

  const statusByNode = new Map(nodes.map((n) => [n.id, n.data.status]));

  const edges = bp.edges.map((edge) => {
    const share = edge.branchShare ?? 1;
    const targetStatus = statusByNode.get(edge.to) ?? "normal";
    const data: ProcessEdgeData = {
      volumePerMin: Math.round(bp.throughputPerMin * share),
      avgTransitionMs: Math.round(bp.avgDurationMs * 0.02 * rng.float(0.6, 1.8)),
      status: targetStatus,
      branchShare: edge.branchShare,
    };
    return {
      id: `${edge.from}__${edge.to}`,
      source: edge.from,
      target: edge.to,
      label: edge.label,
      data,
    };
  });

  return { processId: bp.id, nodes, edges };
}

function healthSeriesFor(bp: ProcessBlueprint): TimeSeriesPoint[] {
  if (bp.status === "unknown") return [];
  const rng = createRandom(bp.seed + 11);
  return roundSeries(
    buildSeries({
      rng,
      points: 48,
      endsAt: REFERENCE_NOW,
      intervalMs: 1_800_000,
      base: bp.healthScore - bp.healthDelta,
      volatility: 0.015,
      drift: bp.healthDelta / Math.max(1, bp.healthScore),
      min: 20,
      max: 100,
      seasonalAmplitude: 0.012,
    }),
    1,
  );
}

export function buildProcessSummary(bp: ProcessBlueprint): ProcessSummary {
  const rng = createRandom(bp.seed + 5);
  return {
    id: bp.id,
    name: bp.name,
    slug: bp.slug,
    domain: bp.domain,
    owner: bp.owner,
    ownerTeam: bp.ownerTeam,
    status: bp.status,
    healthScore: bp.healthScore,
    healthDelta: bp.healthDelta,
    throughputPerMin: bp.throughputPerMin,
    avgDurationMs: bp.avgDurationMs,
    p95DurationMs: Math.round(bp.avgDurationMs * rng.float(2.1, 3.2)),
    errorRatePct: bp.errorRatePct,
    slaCompliancePct: bp.slaCompliancePct,
    slaTargetMs: bp.slaTargetMs,
    volume24h: Math.round(bp.throughputPerMin * 60 * 24 * rng.float(0.86, 1.02)),
    activeSignals: 0,
    openRecommendations: 0,
    healthSeries: healthSeriesFor(bp),
    lastEventAt: REFERENCE_NOW - rng.int(2, 240) * 1000,
  };
}

export function buildProcessDetail(bp: ProcessBlueprint): ProcessDetail {
  const summary = buildProcessSummary(bp);
  const rng = createRandom(bp.seed + 31);
  const unknown = bp.status === "unknown";

  const latencySeries = unknown
    ? []
    : roundSeries(
        buildSeries({
          rng,
          points: 72,
          endsAt: REFERENCE_NOW,
          intervalMs: 600_000,
          base: bp.avgDurationMs,
          volatility: 0.06,
          drift: bp.degradation * 0.4,
          spike: bp.degradation,
          min: 1,
        }),
        0,
      );

  const throughputSeries = unknown
    ? []
    : roundSeries(
        buildSeries({
          rng,
          points: 72,
          endsAt: REFERENCE_NOW,
          intervalMs: 600_000,
          base: bp.throughputPerMin,
          volatility: 0.05,
          drift: 0.02,
          seasonalAmplitude: 0.1,
          min: 0,
        }),
        0,
      );

  const errorSeries = unknown
    ? []
    : roundSeries(
        buildSeries({
          rng,
          points: 72,
          endsAt: REFERENCE_NOW,
          intervalMs: 600_000,
          base: bp.errorRatePct,
          volatility: 0.16,
          spike: bp.degradation * 1.4,
          min: 0,
          max: 100,
        }),
        2,
      );

  const slaSeries = unknown
    ? []
    : roundSeries(
        buildSeries({
          rng,
          points: 72,
          endsAt: REFERENCE_NOW,
          intervalMs: 600_000,
          base: bp.slaCompliancePct,
          volatility: 0.008,
          drift: -bp.degradation * 0.05,
          min: 0,
          max: 100,
        }),
        1,
      );

  const graph = buildProcessGraph(bp);

  const metrics: Metric[] = [
    {
      key: "latency",
      label: "Average duration",
      value: bp.avgDurationMs,
      unit: "ms",
      polarity: "lower-is-better",
      threshold: bp.slaTargetMs,
      series: latencySeries,
      delta: {
        absolute: Math.round(bp.avgDurationMs * bp.degradation * 0.6),
        percent: bp.degradation * 0.6,
        direction: bp.degradation > 0.05 ? "up" : "flat",
      },
      description: "Mean wall-clock time from first to last step, measured per completed run.",
    },
    {
      key: "p95",
      label: "p95 duration",
      value: summary.p95DurationMs,
      unit: "ms",
      polarity: "lower-is-better",
      threshold: bp.slaTargetMs * 1.5,
      delta: {
        absolute: Math.round((summary.p95DurationMs ?? 0) * bp.degradation * 0.8),
        percent: bp.degradation * 0.8,
        direction: bp.degradation > 0.05 ? "up" : "flat",
      },
      description: "95th percentile duration. The tail is what customers notice.",
    },
    {
      key: "throughput",
      label: "Throughput",
      value: bp.throughputPerMin,
      unit: "per-minute",
      polarity: "higher-is-better",
      series: throughputSeries,
      delta: { absolute: 18, percent: 0.021, direction: "up" },
      description: "Completed runs per minute averaged over the selected window.",
    },
    {
      key: "error-rate",
      label: "Error rate",
      value: bp.errorRatePct,
      unit: "percent",
      polarity: "lower-is-better",
      threshold: 1,
      series: errorSeries,
      delta: {
        absolute: bp.errorRatePct * bp.degradation,
        percent: bp.degradation,
        direction: bp.degradation > 0.05 ? "up" : "flat",
      },
      description: "Share of runs terminating in a failure state, excluding successful retries.",
    },
    {
      key: "sla",
      label: "SLA compliance",
      value: bp.slaCompliancePct,
      unit: "percent",
      polarity: "higher-is-better",
      threshold: 99,
      series: slaSeries,
      delta: {
        absolute: -bp.degradation * 3,
        percent: -bp.degradation * 0.04,
        direction: bp.degradation > 0.05 ? "down" : "flat",
      },
      description: "Runs completing inside the agreed target window.",
    },
    {
      key: "volume",
      label: "Volume · 24h",
      value: summary.volume24h,
      unit: "count",
      polarity: "neutral",
      delta: { absolute: 12_400, percent: 0.031, direction: "up" },
      description: "Total runs started in the last 24 hours.",
    },
  ];

  const stages = bp.nodes.map((node, index) => ({
    stage: node.stage,
    label: node.label,
    avgMs: unknown ? 0 : Math.round(bp.avgDurationMs * node.weight),
    sharePct: Math.round(node.weight * 100),
    status: graph.nodes[index]?.data.status ?? "normal",
  }));

  return {
    ...summary,
    description: bp.description,
    dependencies: bp.dependencies,
    metrics,
    latencySeries,
    throughputSeries,
    errorSeries,
    slaSeries,
    stages,
  };
}

export const PROCESSES: ProcessSummary[] = PROCESS_BLUEPRINTS.map(buildProcessSummary);

export const PROCESS_DETAILS: Record<string, ProcessDetail> = Object.fromEntries(
  PROCESS_BLUEPRINTS.map((bp) => [bp.id, buildProcessDetail(bp)]),
);

export const PROCESS_GRAPHS: Record<string, ProcessGraph> = Object.fromEntries(
  PROCESS_BLUEPRINTS.map((bp) => [bp.id, buildProcessGraph(bp)]),
);

export const PROCESS_BY_ID = new Map(PROCESSES.map((p) => [p.id, p]));

export { STAGE_LABEL, healthToStatus };
