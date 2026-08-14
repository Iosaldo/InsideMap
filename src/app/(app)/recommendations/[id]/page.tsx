import type { Metadata } from "next";

import { PageContainer } from "@/components/layout/app-shell";
import { RecommendationDetail } from "@/features/recommendations/recommendation-detail";
import { RECOMMENDATION_BY_ID } from "@/mocks/recommendations";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const recommendation = RECOMMENDATION_BY_ID.get(id);
  return { title: recommendation?.title ?? "Recommendation", description: recommendation?.problem };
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
