import type { Metadata } from "next";

import { PageContainer } from "@/components/layout/app-shell";
import { SimulationDetail } from "@/features/simulations/simulation-detail";
import { SIMULATION_BY_ID } from "@/mocks/simulations";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const simulation = SIMULATION_BY_ID.get(id);
  return { title: simulation?.name ?? "Simulation", description: simulation?.description };
}

export default async function SimulationDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;

  return (
    <PageContainer>
      <SimulationDetail simulationId={id} />
    </PageContainer>
  );
}
