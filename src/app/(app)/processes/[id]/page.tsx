import type { Metadata } from "next";

import { PageContainer } from "@/components/layout/app-shell";
import { ProcessDetail } from "@/features/processes/process-detail";
import { PROCESS_DETAILS } from "@/mocks/processes";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const process = PROCESS_DETAILS[id];
  return {
    title: process?.name ?? "Process",
    description: process?.description,
  };
}

/**
 * Pre-rendered for every known process. Real deployments would fetch the id list
 * from the API here; the shape of the call is the same.
 */
export function generateStaticParams() {
  return Object.keys(PROCESS_DETAILS).map((id) => ({ id }));
}

export default async function ProcessDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  return (
    <PageContainer>
      <ProcessDetail processId={id} />
    </PageContainer>
  );
}
