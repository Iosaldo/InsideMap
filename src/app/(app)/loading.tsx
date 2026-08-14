import { PageContainer } from "@/components/layout/app-shell";
import { CardSkeleton, KpiSkeleton } from "@/components/common/states";
import { Skeleton } from "@/components/ui/primitives";

/**
 * Route-level fallback. Mirrors the general page rhythm — header, then a metric
 * strip, then panels — so the transition into any real page is a settling rather
 * than a jump.
 */
export default function AppLoading() {
  return (
    <PageContainer className="space-y-5">
      <div className="space-y-2">
        <Skeleton className="h-6 w-56" />
        <Skeleton className="h-4 w-80" />
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-5">
        {Array.from({ length: 5 }, (_, i) => (
          <KpiSkeleton key={i} />
        ))}
      </div>

      <div className="grid gap-3 xl:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
        <CardSkeleton height={260} />
        <CardSkeleton height={260} />
      </div>
    </PageContainer>
  );
}
