import type { Metadata } from "next";

import { PageContainer } from "@/components/layout/app-shell";
import { SignalDetail } from "@/features/signals/signal-detail";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  return { title: `Signal ${id}` };
}

export default async function SignalDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  return (
    <PageContainer>
      <SignalDetail signalId={id} />
    </PageContainer>
  );
}
