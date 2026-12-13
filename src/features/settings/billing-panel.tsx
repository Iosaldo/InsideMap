"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";

import { Can } from "@/components/common/can";
import { CardSkeleton, ErrorState } from "@/components/common/states";
import { PlanBadge, SubscriptionStatusBadge, UsageBar } from "@/components/billing/entitlements";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useBilling } from "@/hooks/use-insight-queries";
import * as billingApi from "@/lib/api/billing.api";
import { billingAttention } from "@/lib/billing/attention";
import {
  CHECKOUT_CANCELED_PATH,
  CHECKOUT_SUCCESS_PATH,
  checkoutRequest,
  parsePaidPlan,
  type PaidSelfServePlan,
} from "@/lib/billing/plan-intent";
import { formatDate } from "@/lib/format";
import { isExternalHref, PLAN_CATALOGUE, PRICE_TAX_NOTE, planById, planCtaHref } from "@/lib/plans";
import { isSafeHttpUrl } from "@/lib/safe-url";
import { cn } from "@/lib/utils";

export function BillingSettings() {
  return (
    <Can
      permission="billing.manage"
      fallback={
        <Card>
          <CardContent className="p-4">
            <p className="text-sm text-muted-foreground">
              Plan and usage are visible to the workspace owner.
            </p>
          </CardContent>
        </Card>
      }
    >
      <BillingPanel />
    </Can>
  );
}

function BillingPanel() {
  const { data, isLoading, error, refetch } = useBilling();
  const [busy, setBusy] = useState<string | null>(null);
  const searchParams = useSearchParams();
  const router = useRouter();

  const checkoutFlag = searchParams.get("checkout");
  const intendedPlan = parsePaidPlan(searchParams.get("plan"));

  useEffect(() => {
    if (checkoutFlag === "success") {
      router.replace(CHECKOUT_SUCCESS_PATH);
      return;
    }
    if (checkoutFlag === "canceled") {
      router.replace(CHECKOUT_CANCELED_PATH);
    }
  }, [checkoutFlag, router]);

  async function go(label: string, run: () => Promise<{ url?: string } | { subscription?: unknown } | void>) {
    setBusy(label);
    try {
      const result = await run();
      if (result && "url" in result && result.url) {
        if (!isSafeHttpUrl(result.url)) {
          toast.error("The billing provider returned an unusable URL.");
          return;
        }
        window.location.assign(result.url);
        return;
      }
      await refetch();
      toast.success("Subscription updated");
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : "Billing request failed");
    } finally {
      setBusy(null);
    }
  }

  function startPaidCheckout(plan: PaidSelfServePlan) {
    return go(plan, () => billingApi.startCheckout(checkoutRequest(plan, window.location.origin)));
  }

  useEffect(() => {
    if (!data || !intendedPlan) return;
    if (checkoutFlag === "success" || checkoutFlag === "canceled") return;
    if (data.subscription.plan === intendedPlan) {
      router.replace("/settings/billing");
      return;
    }
    if (!data.stripeConfigured) return;
    const intentKey = `insidemap.checkout-intent.${intendedPlan}`;
    if (sessionStorage.getItem(intentKey)) return;
    sessionStorage.setItem(intentKey, "1");
    void startPaidCheckout(intendedPlan);
    // One-shot from `?plan=`. Listing startPaidCheckout would retrigger on busy.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, intendedPlan, checkoutFlag, router]);

  if (isLoading) return <CardSkeleton height={280} />;
  if (error) return <ErrorState error={error} onRetry={() => refetch()} compact />;
  if (!data) return null;

  const current = planById(data.subscription.plan);
  const usage = data.usage;
  const lastDay = usage.periodEnd - 1;
  const salesHref = planCtaHref("enterprise");
  const salesExternal = isExternalHref(salesHref);
  const attention = billingAttention(data.subscription.status, data.subscription.writeAccess);

  return (
    <div className="space-y-4">
      {attention && (
        <div
          className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-critical-border bg-critical-bg px-3 py-2.5 text-sm text-critical"
          role="status"
        >
          <p>
            <span className="font-medium">{attention.title}. </span>
            {attention.body}
          </p>
          {attention.action === "portal" && data.subscription.billingProvider === "stripe" && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy !== null}
              onClick={() => void go("portal", () => billingApi.openBillingPortal())}
            >
              Update payment
            </Button>
          )}
        </div>
      )}

      {intendedPlan && data.stripeConfigured && data.subscription.plan !== intendedPlan && (
        <p className="rounded-md border border-border px-3 py-2 text-sm text-muted-foreground" role="status">
          {busy === intendedPlan
            ? `Opening monthly ${planById(intendedPlan).name} checkout…`
            : `Continue to monthly ${planById(intendedPlan).name} (${planById(intendedPlan).monthlyLabel}/month).`}
        </p>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Current plan</CardTitle>
          <div className="flex items-center gap-2">
            <PlanBadge plan={data.subscription.plan} />
            <SubscriptionStatusBadge
              status={data.subscription.status}
              writeAccess={data.subscription.writeAccess}
            />
          </div>
        </CardHeader>
        <CardContent className="p-4">
          <p className="mb-4 max-w-prose text-2xs leading-relaxed text-muted-foreground">
            Effective write limits follow {planById(data.subscription.effectivePlan).name}.
            Quota period {formatDate(usage.periodStart)} – {formatDate(lastDay)} (UTC month).
            Event usage is stored ingest, not operational health.
          </p>
          {data.subscription.currentPeriodEnd && (
            <p className="mb-4 text-2xs text-muted-foreground">
              Current period ends {formatDate(data.subscription.currentPeriodEnd)}
              {data.subscription.cancelAtPeriodEnd ? " · cancels at period end" : ""}.
            </p>
          )}
          <div className="space-y-3">
            <UsageBar label="Users" quota={usage.members} />
            <UsageBar label="Processes" quota={usage.processes} />
            <UsageBar label="Events" quota={usage.eventsThisMonth} />
            <UsageBar label="Integrations" quota={usage.integrations} />
            <UsageBar label="Simulations" quota={usage.simulationsThisMonth} />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Change plan</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 p-4">
          <p className="text-2xs text-muted-foreground">{PRICE_TAX_NOTE} Billed monthly.</p>
          <div className="grid gap-px overflow-hidden rounded-md border border-border bg-border sm:grid-cols-2 xl:grid-cols-5">
            {PLAN_CATALOGUE.map((plan) => {
              const active = plan.id === current.id;
              return (
                <div key={plan.id} className={cn("bg-surface p-4", active && "bg-surface-inset")}>
                  <div className="flex items-center gap-2">
                    <h3 className="text-sm font-semibold">{plan.name}</h3>
                    {active && <span className="text-2xs text-muted-foreground">Current</span>}
                  </div>
                  <p className="mt-1 text-2xs text-muted-foreground">
                    {plan.monthlyLabel}
                    {plan.id !== "free" && plan.id !== "enterprise" ? " / month" : ""}
                  </p>
                  {!active && plan.commercial === "selfServe" && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="mt-3"
                      disabled={busy !== null}
                      onClick={() => void startPaidCheckout(plan.id as PaidSelfServePlan)}
                    >
                      {busy === plan.id ? "Updating…" : "Change"}
                    </Button>
                  )}
                  {!active && plan.id === "free" && data.subscription.billingProvider === "stripe" && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="mt-3"
                      disabled={busy !== null}
                      onClick={() => void go("free", () => billingApi.cancelSubscription(true))}
                    >
                      {busy === "free" ? "Updating…" : "Move to Free"}
                    </Button>
                  )}
                  {!active && plan.commercial === "contactSales" && (
                    <Button variant="outline" size="sm" className="mt-3" asChild>
                      <Link href={salesHref} {...(salesExternal ? { target: "_blank", rel: "noreferrer" } : {})}>
                        Contact Sales
                      </Link>
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
          {!data.stripeConfigured && (
            <p className="text-2xs text-muted-foreground">
              Stripe is not configured in this environment, so Change cannot start a payment yet. Enterprise stays on Contact Sales.
            </p>
          )}
        </CardContent>
        <div className="flex flex-wrap gap-2 border-t border-border px-4 py-2.5">
          {data.subscription.billingProvider === "stripe" && (
            <Button
              variant="outline"
              size="sm"
              disabled={busy !== null}
              onClick={() => void go("portal", () => billingApi.openBillingPortal())}
            >
              Open billing portal
            </Button>
          )}
          {data.subscription.billingProvider === "stripe" &&
            !data.subscription.cancelAtPeriodEnd &&
            data.subscription.status !== "canceled" && (
              <Button
                variant="outline"
                size="sm"
                disabled={busy !== null}
                onClick={() => void go("cancel", () => billingApi.cancelSubscription(true))}
              >
                Cancel at period end
              </Button>
            )}
          {data.subscription.cancelAtPeriodEnd && (
            <Button
              variant="outline"
              size="sm"
              disabled={busy !== null}
              onClick={() => void go("reactivate", () => billingApi.reactivateSubscription())}
            >
              Reactivate
            </Button>
          )}
        </div>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Billing history</CardTitle>
        </CardHeader>
        <CardContent className="p-4">
          {data.invoices.length === 0 ? (
            <p className="text-sm text-muted-foreground">No invoices from the billing provider yet.</p>
          ) : (
            <ul className="divide-y divide-border">
              {data.invoices.map((invoice) => (
                <li key={invoice.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                  <span data-numeric>
                    {(invoice.amountPaidCents / 100).toFixed(2)} {invoice.currency.toUpperCase()}
                  </span>
                  <span className="text-2xs text-muted-foreground">{invoice.status}</span>
                  {isSafeHttpUrl(invoice.hostedInvoiceUrl) && invoice.hostedInvoiceUrl && (
                    <a className="text-2xs underline-offset-4 hover:underline" href={invoice.hostedInvoiceUrl}>
                      Invoice
                    </a>
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
