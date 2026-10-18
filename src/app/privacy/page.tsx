import type { Metadata } from "next";

import { LegalPageLayout } from "@/components/legal/legal-page-layout";
import { PRIVACY } from "@/lib/legal/documents";

export const metadata: Metadata = { title: PRIVACY.title, description: PRIVACY.description };

export default function PrivacyPage() {
  return <LegalPageLayout document={PRIVACY} />;
}
