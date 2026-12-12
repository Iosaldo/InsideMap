import { http } from "./client";
import type { QuotaUsage } from "./organization.api";

export type PlanId = "free" | "starter" | "growth" | "business" | "enterprise";
export type SubscriptionStatus =
  | "trialing"
  | "active"
  | "past_due"
  | "canceled"
  | "incomplete"
  | "incomplete_expired"
  | "unpaid";

export interface BillingEntitlements {
  plan: PlanId;
  effectivePlan: PlanId;
  status: SubscriptionStatus;
  writeAccess: boolean;
  members: number | null;
  processes: number | null;
  eventsPerMonth: number | null;
  eventsPerMinute: number;
  integrations: number | null;
  simulationsPerMonth: number | null;
  eventRetentionDays: number;
  signalRetentionDays: number;
  auditRetentionDays: number;
  apiAccess: boolean;
  webhookAccess: boolean;
  advancedRbac: boolean;
  advancedDetection: boolean;
  advancedAnalytics: boolean;
  sso: boolean;
  scim: boolean;
  customRoles: boolean;
  customIntegrations: boolean;
  dedicatedSupport: boolean;
  customSla: boolean;
}

export interface BillingUsage {
  members: QuotaUsage;
  processes: QuotaUsage;
  integrations: QuotaUsage;
  eventsThisMonth: QuotaUsage;
  simulationsThisMonth: QuotaUsage;
  periodStart: number;
  periodEnd: number;
}

export interface BillingInvoice {
  id: string;
  amountPaidCents: number;
  currency: string;
  status: string;
  createdAt: number;
  hostedInvoiceUrl: string | null;
  periodStart: number | null;
  periodEnd: number | null;
}

export interface BillingOverview {
  subscription: {
    plan: PlanId;
    effectivePlan: PlanId;
    status: SubscriptionStatus;
    billingProvider: "none" | "stripe" | "contract";
    interval: "month" | "year";
    writeAccess: boolean;
    cancelAtPeriodEnd: boolean;
    currentPeriodStart: number | null;
    currentPeriodEnd: number | null;
    trialEndsAt: number | null;
    trialDaysRemaining: number | null;
    trialLabel: string | null;
  };
  entitlements: BillingEntitlements;
  usage: BillingUsage;
  invoices: BillingInvoice[];
  stripeConfigured: boolean;
}

export function getBilling(): Promise<BillingOverview> {
  return http<BillingOverview>("/billing");
}

export function startCheckout(input: {
  plan: "starter" | "growth" | "business";
  /** Always `month` in this console. Annual is not offered. */
  interval?: "month";
  successUrl?: string;
  cancelUrl?: string;
}): Promise<{ url: string }> {
  return http<{ url: string }>("/billing/checkout", {
    method: "POST",
    body: JSON.stringify({
      plan: input.plan,
      interval: input.interval ?? "month",
      ...(input.successUrl ? { successUrl: input.successUrl } : {}),
      ...(input.cancelUrl ? { cancelUrl: input.cancelUrl } : {}),
    }),
  });
}

export function openBillingPortal(): Promise<{ url: string }> {
  return http<{ url: string }>("/billing/portal", { method: "POST", body: JSON.stringify({}) });
}

export function cancelSubscription(atPeriodEnd = true): Promise<BillingOverview> {
  return http<BillingOverview>("/billing/cancel", {
    method: "POST",
    body: JSON.stringify({ atPeriodEnd }),
  });
}

export function reactivateSubscription(): Promise<BillingOverview> {
  return http<BillingOverview>("/billing/reactivate", { method: "POST" });
}
