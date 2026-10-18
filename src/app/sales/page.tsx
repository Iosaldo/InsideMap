import type { Metadata } from "next";

import { SalesForm } from "@/components/contact/sales-form";
import { MarketingFrame } from "@/components/marketing/marketing-frame";

export const metadata: Metadata = {
  title: "Contact sales",
  description: "Talk to InsideMap about an Enterprise contract.",
};

export default function SalesPage() {
  return (
    <MarketingFrame
      kicker="Enterprise"
      title="Contact sales"
      lede="Enterprise is a contract, not a self-serve checkout. Tell us the organization, the team size, and what you need. We reply from the commercial address once that mailbox is set."
      crumb="Contact sales"
    >
      <SalesForm />
    </MarketingFrame>
  );
}
