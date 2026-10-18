import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { BusinessValue } from "@/components/landing/business-value";
import { EnterpriseSystems } from "@/components/landing/enterprise-systems";
import { FinalCta } from "@/components/landing/final-cta";
import { Hero } from "@/components/landing/hero";
import { HowItWorks } from "@/components/landing/how-it-works";
import { IntelligenceFlow } from "@/components/landing/intelligence-flow";
import { LandingFooter } from "@/components/landing/landing-footer";
import { LandingNav } from "@/components/landing/landing-nav";
import { Pricing } from "@/components/landing/pricing";
import { ProblemSection } from "@/components/landing/problem-section";
import { TrustSection } from "@/components/landing/trust-section";
import { getSession } from "@/lib/auth/server";

export const metadata: Metadata = {
  title: { absolute: "InsideMap — Preventive Process Intelligence Platform" },
  description:
    "InsideMap connects to the systems that run your organisation, maps how work actually flows, detects emerging operational risk, explains what is driving it, and helps your teams test the right action before making the change.",
};

export default async function RootPage() {
  if (await getSession()) redirect("/dashboard");

  // `dark landing` pins the marketing surface to the deep-field palette
  // regardless of the visitor's system theme or the console's toggle: the page
  // is art-directed, not a workspace the reader configures.
  return (
    <div className="dark landing min-h-dvh">
      <LandingNav />
      <main id="main">
        <Hero />
        <ProblemSection />
        <HowItWorks />
        <IntelligenceFlow />
        <BusinessValue />
        <Pricing />
        <EnterpriseSystems />
        <TrustSection />
        <FinalCta />
      </main>
      <LandingFooter />
    </div>
  );
}
