import type { Metadata } from "next";

import { PageContainer } from "@/components/layout/app-shell";
import { PageHeader } from "@/components/common/page-header";
import { AuditLog } from "@/features/audit/audit-log";
import { Badge } from "@/components/ui/badge";

export const metadata: Metadata = {
  title: "Audit Log",
  description: "Append-only record of every action taken in this workspace.",
};

export default function AuditPage() {
  return (
    <PageContainer className="space-y-4">
      <PageHeader
        title="Audit Log"
        subtitle="Every action taken in this workspace, recorded against the account that took it. Entries cannot be edited or deleted."
        meta={
          <>
            <Badge variant="outline">Append-only</Badge>
            <Badge variant="outline">400-day retention</Badge>
          </>
        }
      />
      <AuditLog />
    </PageContainer>
  );
}
