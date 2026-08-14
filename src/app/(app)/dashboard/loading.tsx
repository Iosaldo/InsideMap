import { PageContainer } from "@/components/layout/app-shell";
import { CardSkeleton, KpiSkeleton } from "@/components/common/states";
import { Skeleton } from "@/components/ui/primitives";

export default function DashboardLoading() {
  return (
    <PageContainer className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-2">
          <Skeleton className="h-6 w-64" />
          <Skeleton className="h-4 w-96" />
          <div className="flex gap-2 pt-0.5">
            <Skeleton className="h-4 w-20" />
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-4 w-40" />
          </div>
        </div>
        <div className="flex gap-2">
          <Skeleton className="h-8 w-24" />
          <Skeleton className="h-8 w-24" />
          <Skeleton className="h-8 w-32" />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-5">
        {Array.from({ length: 5 }, (_, i) => (
          <KpiSkeleton key={i} />
        ))}
      </div>

      <div className="grid gap-3 xl:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
        <CardSkeleton height={300} />
        <CardSkeleton height={300} />
      </div>

      <CardSkeleton height={72} />

      <div className="grid gap-3 xl:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
        <CardSkeleton height={280} />
        <CardSkeleton height={280} />
      </div>
    </PageContainer>
  );
}
