import type { SubscriptionStatus } from "@/lib/api/billing.api";

export type BillingAttentionKind = "past_due" | "unpaid" | "incomplete";

export interface BillingAttention {
  kind: BillingAttentionKind;
  title: string;
  body: string;
  /** Portal recovers a Stripe subscription; billing is for finishing checkout. */
  action: "portal" | "billing";
}

/**
 * Recovery copy for a subscription the API already returned.
 *
 * `trialing` is a Stripe status, not a product we advertise — no banner, no
 * remaining-days copy. `past_due` still has write access on this backend, so
 * the banner keys off status rather than `writeAccess`.
 */
export function billingAttention(
  status: SubscriptionStatus | string,
  writeAccess: boolean,
): BillingAttention | null {
  if (status === "past_due") {
    return {
      kind: "past_due",
      title: "Payment past due",
      body: "The last invoice could not be collected. Update the payment method to keep this paid plan.",
      action: "portal",
    };
  }

  if (status === "unpaid") {
    return {
      kind: "unpaid",
      title: "Subscription unpaid",
      body: writeAccess
        ? "Invoices are unpaid. Update the payment method to avoid losing the paid plan."
        : "Invoices are unpaid and writes are blocked until payment is recovered.",
      action: "portal",
    };
  }

  if (status === "incomplete" || status === "incomplete_expired") {
    return {
      kind: "incomplete",
      title: "Checkout is incomplete",
      body: "No paid plan is active yet. Return to Billing to start checkout again.",
      action: "billing",
    };
  }

  return null;
}
