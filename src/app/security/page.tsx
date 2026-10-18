import type { Metadata } from "next";

import { LegalPageLayout } from "@/components/legal/legal-page-layout";
import { SECURITY } from "@/lib/legal/documents";

export const metadata: Metadata = { title: SECURITY.title, description: SECURITY.description };

export default function SecurityPage() {
  return <LegalPageLayout document={SECURITY} />;
}
