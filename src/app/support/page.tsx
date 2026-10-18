import type { Metadata } from "next";

import { MarketingFrame } from "@/components/marketing/marketing-frame";
import { SupportCenter } from "@/components/support/support-center";

export const metadata: Metadata = {
  title: "Help center",
  description: "Answers for accounts, billing, connectors, privacy, and technical issues.",
};

export default function SupportPage() {
  return (
    <MarketingFrame
      kicker="Support"
      title="Help center"
      lede="Search the questions we can answer from the product as it works today. Mailboxes that are still placeholders cannot receive a message."
      crumb="Support"
    >
      <SupportCenter />
    </MarketingFrame>
  );
}
