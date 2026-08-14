"use client";

import { useRouter } from "next/navigation";

import { MetricCard } from "@/components/common/metric-card";
import { ErrorState, KpiSkeleton } from "@/components/common/states";
import { useOverviewKpis } from "@/hooks/use-insight-queries";

/** Where each KPI leads when clicked — a number nobody can drill into is decoration. */
const KPI_DESTINATION: Record<string, string> = {
  "active-processes": "/processes",
  "at-risk-processes": "/processes?status=warning,critical",
  "active-signals": "/signals",
  "predicted-impact": "/signals?sort=impact",
  recommendations: "/recommendations",
};

const KPI_ACCENT: Record<string, string> = {
  "active-processes": "var(--chart-1)",
  "at-risk-processes": "var(--status-warn)",
  "active-signals": "var(--chart-5)",
  "predicted-impact": "var(--status-critical)",
  recommendations: "var(--chart-2)",
};

export function KpiRow() {
  const router = useRouter();
  const { data, isLoading, error, refetch } = useOverviewKpis();

  if (isLoading) {
    return (
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-5">
        {Array.from({ length: 5 }, (_, i) => (
          <KpiSkeleton key={i} />
        ))}
      </div>
    );
  }

  if (error) return <ErrorState error={error} onRetry={() => refetch()} compact />;

  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-5">
      {data?.map((metric) => (
        <MetricCard
          key={metric.key}
          metric={metric}
          accent={KPI_ACCENT[metric.key]}
          onClick={() => router.push(KPI_DESTINATION[metric.key] ?? "/dashboard")}
        />
      ))}
    </div>
  );
}
