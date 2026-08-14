import type { Metadata } from "next";

import { PageContainer } from "@/components/layout/app-shell";
import { PageHeader } from "@/components/common/page-header";
import { ProcessMapView } from "@/features/processes/process-map-view";

export const metadata: Metadata = {
  title: "Process Map",
  description: "Graph view of process topology, dependencies and step-level health.",
};

export default async function ProcessMapPage({
  searchParams,
}: {
  searchParams: Promise<{ process?: string }>;
}) {
  const { process } = await searchParams;

  return (
    <PageContainer size="wide" className="flex h-full flex-col gap-4">
      <PageHeader
        title="Process Map"
        subtitle="Where work flows, where it slows, and which dependency each step is waiting on."
      />
      <ProcessMapView initialProcessId={process} />
    </PageContainer>
  );
}
