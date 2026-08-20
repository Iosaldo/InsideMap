import type { Metadata } from "next";

import { PageContainer } from "@/components/layout/app-shell";
import { SimulationDetail } from "@/features/simulations/simulation-detail";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  return { title: `Simulation ${id}` };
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
