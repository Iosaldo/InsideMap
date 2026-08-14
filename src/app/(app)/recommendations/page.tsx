import type { Metadata } from "next";

import { PageContainer } from "@/components/layout/app-shell";
import { PageHeader } from "@/components/common/page-header";
import { RecommendationList } from "@/features/recommendations/recommendation-list";

export const metadata: Metadata = {
  title: "Recommendations",
  description: "Proposed operational changes, each with its evidence and projected effect.",
};

export default function RecommendationsPage() {
  return (
    <PageContainer className="space-y-4">
      <PageHeader
        title="Recommendations"
        subtitle="Each one is an argument: a problem, the evidence for it, a proposed change, and what the model expects that change to do."
      />
      <RecommendationList />
    </PageContainer>
  );
}
