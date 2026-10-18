"use client";

import { useRouter } from "next/navigation";

import { MetricCard } from "@/components/common/metric-card";
import { Card } from "@/components/ui/card";
import { useDashboardSlice } from "@/features/dashboard/dashboard-overview-context";
import type { Metric } from "@/types/common";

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
  const { kpis } = useDashboardSlice();

  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-5">
      {kpis.map((metric) =>
        metric.value === null ? (
          <Card key={metric.key} className="p-3.5">
            <span className="eyebrow truncate">{metric.label}</span>
            <p data-numeric className="mt-2 text-[1.375rem] font-semibold leading-none text-muted-foreground">
              —
            </p>
            <p className="mt-3 text-2xs text-muted-foreground">
              {metric.reason === "collector_stopped_reporting"
                ? "Collectors have stopped reporting"
                : "Not enough data"}
            </p>
          </Card>
        ) : (
          <MetricCard
            key={metric.key}
            metric={metric as Metric}
            accent={KPI_ACCENT[metric.key]}
            onClick={() => router.push(KPI_DESTINATION[metric.key] ?? "/dashboard")}
          />
        ),
      )}
    </div>
  );
}
