import type { Metadata } from "next";

import { PageContainer } from "@/components/layout/app-shell";
import { KattaChat } from "@/features/katta/katta-chat";

export const metadata: Metadata = {
  title: "Katta",
  description: "Ask Katta what is happening in the process. Read-only.",
};

export default function KattaPage() {
  return (
    <PageContainer size="full" className="flex h-full min-h-0 flex-col">
      <KattaChat />
    </PageContainer>
  );
}
