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
import { PrismScene, PrismStage } from "@/components/landing/prism-stage";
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
  //
  // `landing-prism` hands the substrate over to the fixed WebGL crystal behind
  // everything, and each section declares the personality it wants the crystal
  // to hold while the reader is in it. The order below is the argument the page
  // makes; the crystal is the same object, changing state, all the way down.
  return (
    <div className="dark landing landing-prism min-h-dvh">
      <PrismStage>
        <LandingNav />
        <main id="main">
          <PrismScene personality="beacon">
            <Hero />
          </PrismScene>
          <PrismScene personality="strain">
            <ProblemSection />
          </PrismScene>
          <PrismScene personality="lattice">
            <HowItWorks />
          </PrismScene>
          <PrismScene personality="signal">
            <IntelligenceFlow />
          </PrismScene>
          <PrismScene personality="compound">
            <BusinessValue />
          </PrismScene>
          <PrismScene personality="estate">
            <EnterpriseSystems />
          </PrismScene>
          <PrismScene personality="custody">
            <TrustSection />
          </PrismScene>
          <PrismScene personality="ignite">
            <FinalCta />
          </PrismScene>
        </main>
        <LandingFooter />
      </PrismStage>
    </div>
  );
}
