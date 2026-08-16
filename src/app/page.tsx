import type { Metadata } from "next";

import { Architecture } from "@/features/marketing/architecture";
import { ClaimKinds } from "@/features/marketing/claim-kinds";
import { ClosingCta } from "@/features/marketing/closing-cta";
import { CoreFlow } from "@/features/marketing/core-flow";
import { Hero } from "@/features/marketing/hero";
import { MarketingFooter } from "@/features/marketing/marketing-footer";
import { MarketingHeader } from "@/features/marketing/marketing-header";
import { Surfaces } from "@/features/marketing/surfaces";
import { UnknownIsNotZero } from "@/features/marketing/unknown-is-not-zero";

export const metadata: Metadata = {
  // Absolute: the root layout's "%s · InsightOS" template would stutter here.
  title: { absolute: "InsightOS · Preventive Process Intelligence" },
  description:
    "InsightOS observes operational events, maps how work actually flows, detects emerging risk from evidence, simulates a change before you apply it, and hands you the decision with the measurements behind it.",
};

/**
 * The public entry point.
 *
 * Every section is a Server Component — the only client boundary on the page is
 * the theme toggle, which cannot know the resolved colour scheme on the server.
 * The page argues the product's case by rendering it: the signal vignette, the
 * three claim kinds and the unmeasurable ring are built from the same tokens and
 * the same rules as the console itself, so nothing here is a mock-up that can
 * drift away from what the application does.
 */
export default function LandingPage() {
  return (
    <>
      <MarketingHeader />

      <main id="main">
        <Hero />
        <ClaimKinds />
        <CoreFlow />
        <UnknownIsNotZero />
        <Surfaces />
        <Architecture />
        <ClosingCta />
      </main>

      <MarketingFooter />
    </>
  );
}
