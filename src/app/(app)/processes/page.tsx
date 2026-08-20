import type { Metadata } from "next";
import Link from "next/link";
import { Waypoints } from "lucide-react";

import { PageContainer } from "@/components/layout/app-shell";
import { PageHeader } from "@/components/common/page-header";
import { Button } from "@/components/ui/button";
import { ProcessList } from "@/features/processes/process-list";

export const metadata: Metadata = {
  title: "Process Intelligence",
  description: "Every monitored process, ranked by operational health.",
};

export default function ProcessesPage() {
  return (
    <PageContainer className="space-y-4">
      <PageHeader
        title="Process Intelligence"
        subtitle="Every process InsideMap has discovered, ranked so the ones needing attention come first."
        actions={
          <Button variant="secondary" size="sm" asChild>
            <Link href="/process-map">
              <Waypoints />
              Open process map
            </Link>
          </Button>
        }
      />
      <ProcessList />
    </PageContainer>
  );
}
