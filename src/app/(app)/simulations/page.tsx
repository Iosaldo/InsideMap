import { Suspense } from "react";
import type { Metadata } from "next";

import { PageContainer } from "@/components/layout/app-shell";
import { PageHeader } from "@/components/common/page-header";
import { CardSkeleton } from "@/components/common/states";
import { ScenarioSimulator } from "@/features/simulations/scenario-simulator";
import { SimulationList } from "@/features/simulations/simulation-list";

export const metadata: Metadata = {
  title: "Scenario Simulator",
  description: "Test operational changes before applying them.",
};

export default function SimulationsPage() {
  return (
    <PageContainer size="wide" className="space-y-5">
      <PageHeader
        title="Scenario Simulator"
        subtitle="Test operational changes before applying them. Every output here is a model prediction, shown with the uncertainty and assumptions behind it."
      />

      <Suspense
        fallback={
          <div className="grid gap-3 xl:grid-cols-[19rem_minmax(0,1fr)_21rem]">
            <CardSkeleton height={420} />
            <CardSkeleton height={420} />
            <CardSkeleton height={420} />
          </div>
        }
      >
        <ScenarioSimulator />
      </Suspense>

      <SimulationList />
    </PageContainer>
  );
}
