import type { Metadata } from "next";
import Link from "next/link";

import { MarketingFrame } from "@/components/marketing/marketing-frame";
import { PlaceholderText } from "@/components/legal/placeholder-text";
import { PLAN_CATALOGUE } from "@/lib/plans";
import { SITE } from "@/lib/site";

export const metadata: Metadata = {
  title: "Billing and subscriptions",
  description: "How InsideMap plans, renewal, cancellation, and invoices work.",
};

export default function BillingInfoPage() {
  return (
    <MarketingFrame
      kicker="Billing"
      title="Billing and subscriptions"
      lede="Prices come from the same catalogue as the pricing page. Anything still undecided is marked TODO."
      crumb="Billing"
    >
      <div className="max-w-3xl space-y-10 text-sm leading-relaxed text-muted-foreground">
        <section>
          <h2 className="text-lg font-semibold text-foreground">Plans and prices</h2>
          <ul className="mt-4 divide-y divide-border rounded-lg border border-border">
            {PLAN_CATALOGUE.map((plan) => (
              <li key={plan.id} className="flex items-baseline justify-between gap-4 px-4 py-3">
                <span className="font-medium text-foreground">{plan.name}</span>
                <span>
                  {plan.monthlyLabel}
                  {plan.yearlyLabel ? ` · ${plan.yearlyLabel}` : ""}
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-3">
            Full limits are on <Link href="/pricing" className="text-foreground underline-offset-4 hover:underline">pricing</Link>.
            Paid plans are Starter, Growth, and Business. Enterprise is a contract, not a self-serve price.
          </p>
        </section>

        <section>
          <h2 className="text-lg font-semibold text-foreground">Monthly and yearly billing</h2>
          <p className="mt-3">
            Checkout asks for a month or a year. The yearly amount shown on each paid plan is the figure in the catalogue, not a second price list.
          </p>
        </section>

        <section>
          <h2 className="text-lg font-semibold text-foreground">Renewal</h2>
          <p className="mt-3">
            A paid subscription renews automatically at the end of the period until an owner cancels it. The charge uses the payment method stored by Stripe.
          </p>
        </section>

        <section>
          <h2 className="text-lg font-semibold text-foreground">Cancellation</h2>
          <p className="mt-3">
            Owners cancel in Settings → Billing. The default is the end of the current period. The organization keeps the paid plan until then. Canceling does not delete data.
          </p>
        </section>

        <section>
          <h2 className="text-lg font-semibold text-foreground">Refunds</h2>
          <p className="mt-3">
            <PlaceholderText text={SITE.legal.refundPolicy} />
          </p>
        </section>

        <section>
          <h2 className="text-lg font-semibold text-foreground">Changing plan</h2>
          <p className="mt-3">
            An owner starts a plan change from Settings → Billing, which opens Stripe checkout or the billing portal. How a mid-cycle change is prorated is not published. TODO: proration rule.
          </p>
        </section>

        <section>
          <h2 className="text-lg font-semibold text-foreground">Invoices</h2>
          <p className="mt-3">
            When a Stripe subscription exists, the owner can see invoices in Settings → Billing. This public page does not list anyone’s invoices.
          </p>
        </section>

        <section>
          <h2 className="text-lg font-semibold text-foreground">Payment methods</h2>
          <p className="mt-3">
            <PlaceholderText text={SITE.legal.paymentMethods} /> Card details are entered on Stripe, not on this site.
          </p>
        </section>

        <section>
          <h2 className="text-lg font-semibold text-foreground">Trials</h2>
          <p className="mt-3">
            <PlaceholderText text={SITE.legal.trialLength} /> A trial is only offered when that deployment is configured for one.
          </p>
        </section>
      </div>
    </MarketingFrame>
  );
}
