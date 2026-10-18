import type { Metadata } from "next";

import { MarketingFrame } from "@/components/marketing/marketing-frame";
import { SITE, isPlaceholder } from "@/lib/site";

export const metadata: Metadata = {
  title: "About",
  description: "About InsideMap. Company details that are not set yet are marked TODO.",
};

export default function AboutPage() {
  return (
    <MarketingFrame
      kicker="Company"
      title="About"
      lede={`${SITE.productName} maps how work actually flows, detects emerging operational risk, and lets a team test a change before applying it.`}
      crumb="About"
    >
      {![SITE.company.legalName, SITE.company.address, SITE.company.vatId].every(isPlaceholder) && (
        <p className="max-w-2xl text-sm leading-relaxed text-muted-foreground">
          {[SITE.company.legalName, SITE.company.address, SITE.company.vatId].filter((part) => !isPlaceholder(part)).join(" · ")}
        </p>
      )}
    </MarketingFrame>
  );
}
