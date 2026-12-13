import type { PlanId } from "@/lib/plans";

/**
 * Self-serve paid SKUs that Checkout can open.
 *
 * Enterprise is a contract. Free is not a Stripe price. Annual is not offered
 * yet — keep this list monthly-only so a later toggle can add `year` without
 * changing how `?plan=` is parsed.
 */
export const PAID_SELF_SERVE_PLANS = ["starter", "growth", "business"] as const;

export type PaidSelfServePlan = (typeof PAID_SELF_SERVE_PLANS)[number];

export const CHECKOUT_SUCCESS_PATH = "/settings/billing/success";
export const CHECKOUT_CANCELED_PATH = "/settings/billing/canceled";

export function isPaidSelfServePlan(value: string): value is PaidSelfServePlan {
  return value === "starter" || value === "growth" || value === "business";
}

/** Reads `?plan=` from a public CTA, signup, onboarding or billing URL. */
export function parsePaidPlan(value: string | null | undefined): PaidSelfServePlan | null {
  if (!value) return null;
  const normalized = value.trim().toLowerCase();
  return isPaidSelfServePlan(normalized) ? normalized : null;
}

export function planOnboardingPath(plan: PaidSelfServePlan): string {
  return `/onboarding/organization?plan=${plan}`;
}

export function planBillingPath(plan: PaidSelfServePlan): string {
  return `/settings/billing?plan=${plan}`;
}

/** After signup the person still has to verify and sign in; `next` carries the plan. */
export function loginWithPlanNext(plan: PaidSelfServePlan): string {
  return `/login?next=${encodeURIComponent(planOnboardingPath(plan))}`;
}

/**
 * Body for POST /billing/checkout.
 *
 * Interval is always `month`. The API also accepts `year`; this console does
 * not send it until annual prices are offered. `successUrl` / `cancelUrl` are
 * absolute because the API schema is `z.string().url()`.
 */
export function checkoutRequest(
  plan: PaidSelfServePlan,
  origin: string,
): {
  plan: PaidSelfServePlan;
  interval: "month";
  successUrl: string;
  cancelUrl: string;
} {
  const base = origin.replace(/\/+$/, "");
  return {
    plan,
    interval: "month",
    successUrl: `${base}${CHECKOUT_SUCCESS_PATH}`,
    cancelUrl: `${base}${CHECKOUT_CANCELED_PATH}`,
  };
}

export function isCheckoutPlan(plan: PlanId): plan is PaidSelfServePlan {
  return isPaidSelfServePlan(plan);
}
