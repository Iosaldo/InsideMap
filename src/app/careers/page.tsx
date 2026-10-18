import type { Metadata } from "next";
import Link from "next/link";

import { MarketingFrame } from "@/components/marketing/marketing-frame";

export const metadata: Metadata = {
  title: "Careers",
  description: "InsideMap is not publishing open roles. This page is not a job offer.",
};

export default function CareersPage() {
  return (
    <MarketingFrame
      kicker="Company"
      title="Careers"
      lede="There are no open roles. Nothing on this page is a job offer."
      crumb="Careers"
    >
      <p className="max-w-2xl text-sm leading-relaxed text-muted-foreground">
        InsideMap is not hiring through this page. If you want to write anyway, use{" "}
        <Link href="/contact" className="text-foreground underline-offset-4 hover:underline">
          contact
        </Link>
        .
      </p>
    </MarketingFrame>
  );
}
