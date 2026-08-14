import { Suspense } from "react";
import type { Metadata } from "next";

import { PageContainer } from "@/components/layout/app-shell";
import { PageHeader } from "@/components/common/page-header";
import { RowSkeleton } from "@/components/common/states";
import { Card } from "@/components/ui/card";
import { EventTimeline } from "@/features/events/event-timeline";

export const metadata: Metadata = {
  title: "Events",
  description: "The raw operational event stream across every connected source.",
};

export default function EventsPage() {
  return (
    <PageContainer className="space-y-4">
      <PageHeader
        title="Events"
        subtitle="Everything InsightOS has observed, in the order it happened. This is the ground truth every signal is derived from."
      />
      {/* useSearchParams needs a Suspense boundary during static generation. */}
      <Suspense
        fallback={
          <Card>
            <RowSkeleton rows={10} />
          </Card>
        }
      >
        <EventTimeline />
      </Suspense>
    </PageContainer>
  );
}
