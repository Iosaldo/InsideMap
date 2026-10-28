import type { Metadata } from "next";

import { requireSession } from "@/lib/auth/server";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

/**
 * Post-signup setup sits outside `(app)` so it does not render the console
 * chrome, but it is still a signed-in surface. Middleware already sent anyone
 * without a cookie to `/login`; this check runs anyway so a matcher miss cannot
 * render the form unauthenticated.
 */
export default async function OnboardingLayout({ children }: { children: React.ReactNode }) {
  await requireSession();
  return children;
}
