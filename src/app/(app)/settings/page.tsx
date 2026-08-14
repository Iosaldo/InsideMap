import type { Metadata } from "next";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";

import { PageContainer } from "@/components/layout/app-shell";
import { PageHeader } from "@/components/common/page-header";
import { AuditLog } from "@/features/audit/audit-log";
import { PermissionMatrix } from "@/features/team/permission-matrix";
import { TeamTable } from "@/features/team/team-table";
import { IntegrationGrid } from "@/features/integrations/integration-grid";
import {
  BillingSettings,
  DangerZone,
  GeneralSettings,
  SecuritySettings,
} from "@/features/settings/settings-panels";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/primitives";

export const metadata: Metadata = {
  title: "Settings",
  description: "Organization, access, security, integrations and data retention.",
};

const TABS = [
  { value: "general", label: "General" },
  { value: "members", label: "Members" },
  { value: "roles", label: "Roles" },
  { value: "integrations", label: "Integrations" },
  { value: "security", label: "Security" },
  { value: "audit", label: "Audit" },
  { value: "billing", label: "Billing" },
];

export default function SettingsPage() {
  return (
    <PageContainer className="space-y-4">
      <PageHeader
        title="Settings"
        subtitle="Workspace configuration, access control and data governance."
        actions={
          <Button variant="ghost" size="sm" asChild>
            <Link href="/audit">
              Full audit log
              <ArrowUpRight />
            </Link>
          </Button>
        }
      />

      <Tabs defaultValue="general" className="space-y-4">
        <TabsList className="overflow-x-auto">
          {TABS.map((tab) => (
            <TabsTrigger key={tab.value} value={tab.value}>
              {tab.label}
            </TabsTrigger>
          ))}
        </TabsList>

        <TabsContent value="general" className="space-y-4">
          <GeneralSettings />
          <DangerZone />
        </TabsContent>
        <TabsContent value="members">
          <TeamTable />
        </TabsContent>
        <TabsContent value="roles">
          <PermissionMatrix />
        </TabsContent>
        <TabsContent value="integrations">
          <IntegrationGrid />
        </TabsContent>
        <TabsContent value="security">
          <SecuritySettings />
        </TabsContent>
        <TabsContent value="audit">
          <AuditLog />
        </TabsContent>
        <TabsContent value="billing">
          <BillingSettings />
        </TabsContent>
      </Tabs>
    </PageContainer>
  );
}
