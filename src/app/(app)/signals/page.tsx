import type { Metadata } from "next";

import { PageContainer } from "@/components/layout/app-shell";
import { PageHeader } from "@/components/common/page-header";
import { SignalConsole } from "@/features/signals/signal-console";

export const metadata: Metadata = {
  title: "Signals",
  description: "Detected anomalies with the evidence behind each detection.",
};

export default function SignalsPage() {
  return (
    <PageContainer className="space-y-4">
      <PageHeader
        title="Signals"
        subtitle="Every detection, with the measurements it rests on. A signal is an observation — not yet a diagnosis."
      />
      <SignalConsole />
    </PageContainer>
  );
}
