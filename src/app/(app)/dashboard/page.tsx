import type { Metadata } from "next";

import { PageContainer } from "@/components/layout/app-shell";
import { DashboardHeader } from "@/features/dashboard/dashboard-header";
import { DashboardOverviewProvider } from "@/features/dashboard/dashboard-overview-context";
import { EmergingRisksPanel } from "@/features/dashboard/emerging-risks";
import { EventVolumeStrip } from "@/features/dashboard/event-volume-strip";
import { KpiRow } from "@/features/dashboard/kpi-row";
import { OperationalHealthPanel } from "@/features/dashboard/operational-health";
import { PriorityRecommendations } from "@/features/dashboard/priority-recommendations";
import { ProcessPerformancePanel } from "@/features/dashboard/process-performance";
import { RecentSignalsPanel } from "@/features/dashboard/recent-signals";

export const metadata: Metadata = {
  title: "Operational Intelligence",
  description: "Understand what is happening before it becomes a problem.",
};

/**
 * The overview is arranged to answer the product's five questions in order,
 * top to bottom: what is the state, what is going wrong, where, what was
 * observed, and what should be done about it. The situation (health + risk)
 * leads; granular KPIs are supporting detail, not the first thing read.
 */
export default function DashboardPage() {
  return (
    <PageContainer className="space-y-5">
      <DashboardHeader />
      <DashboardOverviewProvider>
        <div className="grid gap-3 xl:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
          <OperationalHealthPanel />
          <EmergingRisksPanel />
        </div>

        <KpiRow />

        <EventVolumeStrip />

        <div className="grid gap-3 xl:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
          <ProcessPerformancePanel />
          <RecentSignalsPanel />
        </div>

        <PriorityRecommendations />
      </DashboardOverviewProvider>
    </PageContainer>
  );
}
