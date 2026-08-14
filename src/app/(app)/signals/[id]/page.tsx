import type { Metadata } from "next";

import { PageContainer } from "@/components/layout/app-shell";
import { SignalDetail } from "@/features/signals/signal-detail";
import { SIGNAL_BY_ID } from "@/mocks/signals";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const signal = SIGNAL_BY_ID.get(id);
  return { title: signal?.title ?? "Signal", description: signal?.summary };
}

export default async function SignalDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  return (
    <PageContainer>
      <SignalDetail signalId={id} />
    </PageContainer>
  );
}
