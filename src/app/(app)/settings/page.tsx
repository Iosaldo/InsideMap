import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowUpRight } from "lucide-react";

import { PageContainer } from "@/components/layout/app-shell";
import { PageHeader } from "@/components/common/page-header";
import { AuditLog } from "@/features/audit/audit-log";
import { PermissionMatrix } from "@/features/team/permission-matrix";
import { TeamTable } from "@/features/team/team-table";
import { IntegrationGrid } from "@/features/integrations/integration-grid";
import {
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
];

export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  const { tab } = await searchParams;
  if (tab === "billing") redirect("/settings/billing");
  const initial = TABS.find((item) => item.value === tab)?.value ?? "general";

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

      <Tabs defaultValue={initial} className="space-y-4">
        <TabsList className="overflow-x-auto">
          {TABS.map((item) => (
            <TabsTrigger key={item.value} value={item.value}>
              {item.label}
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
      </Tabs>
    </PageContainer>
  );
}
