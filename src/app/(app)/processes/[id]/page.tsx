import type { Metadata } from "next";

import { PageContainer } from "@/components/layout/app-shell";
import { ProcessDetail } from "@/features/processes/process-detail";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  return {
    title: `Process ${id}`,
  };
}

/**
 * Pre-rendered for every known process. Real deployments would fetch the id list
 * from the API here; the shape of the call is the same.
 */
export default async function ProcessDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  return (
    <PageContainer>
      <ProcessDetail processId={id} />
    </PageContainer>
  );
}
