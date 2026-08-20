import type { Metadata } from "next";

import { PageContainer } from "@/components/layout/app-shell";
import { PageHeader } from "@/components/common/page-header";
import { IntegrationCatalogueHint, IntegrationGrid } from "@/features/integrations/integration-grid";

export const metadata: Metadata = {
  title: "Integrations",
  description: "Connected systems and the health of every ingestion pipeline.",
};

export default function IntegrationsPage() {
  return (
    <PageContainer className="space-y-4">
      <PageHeader
        title="Integrations"
        subtitle="Every system InsideMap observes. Ingestion health matters as much as the data itself — a silent collector makes a process look healthy when it is simply unmeasured."
      />
      <IntegrationCatalogueHint />
      <IntegrationGrid />
    </PageContainer>
  );
}
