import type { Metadata } from "next";

import { CheckoutResult } from "@/components/billing/checkout-result";
import { PageHeader } from "@/components/common/page-header";
import { PageContainer } from "@/components/layout/app-shell";

export const metadata: Metadata = {
  title: "Checkout cancelled",
  description: "Stripe checkout was cancelled. Nothing was charged.",
};

export default function CheckoutCanceledPage() {
  return (
    <PageContainer className="space-y-4">
      <PageHeader title="Checkout cancelled" subtitle="You left Stripe checkout. The workspace plan did not change." />
      <CheckoutResult
        title="Nothing was charged"
        body="Checkout was cancelled before a payment method was confirmed. You can start again from Billing whenever you are ready. The workspace stays on its current plan."
        actionLabel="Return to billing"
        href="/settings/billing"
      />
    </PageContainer>
  );
}
