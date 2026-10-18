import type { Metadata } from "next";

import { PageContainer } from "@/components/layout/app-shell";
import { PageHeader } from "@/components/common/page-header";
import { BillingSettings } from "@/features/settings/settings-panels";

export const metadata: Metadata = {
  title: "Billing",
  description: "Plan, usage, invoices and subscription lifecycle.",
};

export default function BillingSettingsPage() {
  return (
    <PageContainer className="space-y-4">
      <PageHeader title="Billing" subtitle="Subscription, usage and payment recovery. Limits are enforced by the API." />
      <BillingSettings />
    </PageContainer>
  );
}
