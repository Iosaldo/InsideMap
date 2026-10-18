"use client";

import Link from "next/link";
import { ArrowUpRight } from "lucide-react";

import { EmptyState } from "@/components/common/states";
import { RecommendationCard } from "@/features/recommendations/recommendation-card";
import { SectionHeader } from "@/components/common/page-header";
import { Button } from "@/components/ui/button";
import { useDashboardSlice } from "@/features/dashboard/dashboard-overview-context";

export function PriorityRecommendations() {
  const { recommendations: data } = useDashboardSlice();

  return (
    <section className="space-y-3">
      <SectionHeader
        title="Priority Recommendations"
        description="Ranked by expected value — impact weighted by how confident the evidence is."
        actions={
          <Button variant="ghost" size="xs" asChild>
            <Link href="/recommendations">
              All recommendations
              <ArrowUpRight />
            </Link>
          </Button>
        }
      />

      {data.length === 0 && (
        <EmptyState
          compact
          title="No open recommendations"
          description="Every proposal has been decided. New recommendations appear here as signals accumulate enough evidence to support one."
        />
      )}

      {data.length > 0 && (
        <div className="grid gap-3 lg:grid-cols-2 xl:grid-cols-3">
          {data.map((recommendation) => (
            <RecommendationCard key={recommendation.id} recommendation={recommendation} />
          ))}
        </div>
      )}
    </section>
  );
}
