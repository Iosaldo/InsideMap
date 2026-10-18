import type { Metadata } from "next";

import { OpenCookiePreferences } from "@/components/cookies/cookie-banner";
import { LegalPageLayout } from "@/components/legal/legal-page-layout";
import { COOKIES } from "@/lib/legal/documents";

export const metadata: Metadata = { title: COOKIES.title, description: COOKIES.description };

export default function CookiesPage() {
  return (
    <LegalPageLayout
      document={COOKIES}
      extra={
        <div className="border-t border-border py-8">
          <h2 className="text-lg font-semibold tracking-[-0.02em]">Your choice on this browser</h2>
          <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
            Opens the same panel as the banner. Optional categories stay off until you allow them.
          </p>
          <div className="mt-4">
            <OpenCookiePreferences />
          </div>
        </div>
      }
    />
  );
}
