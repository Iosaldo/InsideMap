import { Suspense } from "react";
import type { Metadata } from "next";

import { AuthShell } from "@/features/auth/auth-shell";
import { ResetPasswordForm } from "@/features/auth/reset-password-form";

export const metadata: Metadata = {
  title: { absolute: "Set a new password · InsideMap" },
  robots: { index: false, follow: false },
};

/**
 * Rendered dynamically: it reads the `token` parameter, and a statically cached
 * version of a page that carries a credential in its URL is a page that can be
 * served to the wrong person.
 */
export const dynamic = "force-dynamic";

export default function ResetPasswordPage() {
  return (
    <AuthShell
      title="Set a new password"
      subtitle="Choose a new password for your InsideMap account."
    >
      {/* `useSearchParams` needs a boundary; without one the whole route opts
          out of static rendering with a build-time warning. */}
      <Suspense fallback={<div className="h-72" aria-hidden />}>
        <ResetPasswordForm />
      </Suspense>
    </AuthShell>
  );
}
