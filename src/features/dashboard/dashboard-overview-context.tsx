"use client";

import { createContext, useContext, type ReactNode } from "react";

import { ErrorState, CardSkeleton, KpiSkeleton } from "@/components/common/states";
import { Skeleton } from "@/components/ui/primitives";
import { useDashboardOverview } from "@/hooks/use-insight-queries";
import type { DashboardOverview } from "@/types/overview";

const DashboardOverviewContext = createContext<DashboardOverview | null>(null);

/**
 * One GET /overview/dashboard for the whole page.
 *
 * Panels read slices; they must not fire their own list queries while this
 * provider is mounted. A missing snapshot is a programming error, not a
 * fallback to zeros.
 */
export function DashboardOverviewProvider({ children }: { children: ReactNode }) {
  const { data, isLoading, error, refetch } = useDashboardOverview();

  if (isLoading) return <DashboardSkeleton />;
  if (error) {
    return <ErrorState error={error} onRetry={() => refetch()} />;
  }
  if (!data) return null;

  return (
    <DashboardOverviewContext.Provider value={data}>{children}</DashboardOverviewContext.Provider>
  );
}

export function useDashboardSlice(): DashboardOverview {
  const snapshot = useContext(DashboardOverviewContext);
  if (!snapshot) {
    throw new Error("useDashboardSlice must be used under DashboardOverviewProvider");
  }
  return snapshot;
}

function DashboardSkeleton() {
  return (
    <div className="space-y-5">
      <div className="grid gap-3 xl:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
        <CardSkeleton height={168} />
        <CardSkeleton height={168} />
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-5">
        {Array.from({ length: 5 }, (_, i) => (
          <KpiSkeleton key={i} />
        ))}
      </div>
      <Skeleton className="h-24 w-full rounded-lg" />
      <div className="grid gap-3 xl:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
        <CardSkeleton height={280} />
        <CardSkeleton height={280} />
      </div>
      <div className="grid gap-3 lg:grid-cols-2 xl:grid-cols-3">
        {Array.from({ length: 3 }, (_, i) => (
          <CardSkeleton key={i} height={120} />
        ))}
      </div>
    </div>
  );
}
