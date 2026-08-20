import type { Metadata } from "next";

import { PageContainer } from "@/components/layout/app-shell";
import { RecommendationDetail } from "@/features/recommendations/recommendation-detail";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  return { title: `Recommendation ${id}` };
}

export default async function RecommendationDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;

  return (
    <PageContainer>
      <RecommendationDetail recommendationId={id} />
    </PageContainer>
  );
}
