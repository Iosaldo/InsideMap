import type { Metadata } from "next";

import { AuthShell } from "@/features/auth/auth-shell";
import { OAuthCallback } from "@/features/auth/oauth-callback";

export const metadata: Metadata = {
  title: { absolute: "Signing in · InsideMap" },
  robots: { index: false, follow: false },
};

/**
 * Where an OAuth round trip lands.
 *
 * Dynamic because the whole point of this route is the URL it was reached with;
 * a cached version would hand one person's redirect to the next.
 */
export const dynamic = "force-dynamic";

export default function OAuthCallbackPage() {
  return (
    <AuthShell
      title="Signing you in"
      subtitle="Completing the handover from your identity provider."
    >
      <OAuthCallback />
    </AuthShell>
  );
}
