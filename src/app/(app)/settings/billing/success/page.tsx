import type { Metadata } from "next";

import { CheckoutResult } from "@/components/billing/checkout-result";
import { PageHeader } from "@/components/common/page-header";
import { PageContainer } from "@/components/layout/app-shell";

export const metadata: Metadata = {
  title: "Checkout complete",
  description: "Stripe checkout returned successfully.",
};

export default function CheckoutSuccessPage() {
  return (
    <PageContainer className="space-y-4">
      <PageHeader title="Checkout complete" subtitle="Stripe accepted the session. The plan updates when the webhook confirms it." />
      <CheckoutResult
        title="Payment submitted"
        body="Nothing in this console is charged here — Stripe collected the card. The workspace plan and invoices update after the billing webhook lands. Prices exclude VAT; IVA was calculated at checkout."
        actionLabel="Back to billing"
        href="/settings/billing"
      />
    </PageContainer>
  );
}
