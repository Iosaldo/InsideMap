import type { Metadata } from "next";

import { LegalPageLayout } from "@/components/legal/legal-page-layout";
import { TERMS } from "@/lib/legal/documents";

export const metadata: Metadata = { title: TERMS.title, description: TERMS.description };

export default function TermsPage() {
  return <LegalPageLayout document={TERMS} />;
}
