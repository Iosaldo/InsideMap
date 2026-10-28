import type { Metadata } from "next";

import { AppShell } from "@/components/layout/app-shell";
import { requireSession } from "@/lib/auth/server";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

/**
 * The console shell, and the second of the two route checks.
 *
 * The middleware redirects an unauthenticated visitor before this renders; this
 * runs anyway, on the server, because a layout that assumes the middleware ran
 * is a layout that renders a dashboard the day someone narrows the matcher. The
 * data on the page is protected by neither — the API is.
 */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  await requireSession();

  return <AppShell>{children}</AppShell>;
}
