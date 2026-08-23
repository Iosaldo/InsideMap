import type { Metadata } from "next";

import { PageContainer } from "@/components/layout/app-shell";
import { PageHeader } from "@/components/common/page-header";
import { PermissionMatrix } from "@/features/team/permission-matrix";
import { TeamTable } from "@/features/team/team-table";
import { InviteMemberDialog } from "@/features/team/invite-member-dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/primitives";

export const metadata: Metadata = {
  title: "Team",
  description: "Members, roles and access across the workspace.",
};

export default function TeamPage() {
  return (
    <PageContainer className="space-y-4">
      <PageHeader
        title="Team"
        subtitle="Who has access, at what level, and when they were last here."
        actions={<InviteMemberDialog />}
      />

      <Tabs defaultValue="members" className="space-y-4">
        <TabsList>
          <TabsTrigger value="members">Members</TabsTrigger>
          <TabsTrigger value="roles">Roles &amp; permissions</TabsTrigger>
        </TabsList>
        <TabsContent value="members">
          <TeamTable />
        </TabsContent>
        <TabsContent value="roles">
          <PermissionMatrix />
        </TabsContent>
      </Tabs>
    </PageContainer>
  );
}
