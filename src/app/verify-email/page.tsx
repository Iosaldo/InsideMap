import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { Radar } from "lucide-react";

import { VerifyEmail } from "@/features/auth/verify-email";

export const metadata: Metadata = {
  title: "Confirm your email",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

/**
 * Where a verification link lands.
 *
 * Public, because the link may be opened on a device that is not signed in —
 * the token is the proof, not the session.
 */
export default function VerifyEmailPage() {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-background px-4 py-10">
      <div className="w-full max-w-[22rem] text-center">
        <span className="mx-auto mb-4 flex size-9 items-center justify-center rounded-lg border border-border bg-surface-inset">
          <Radar className="size-5 text-primary" />
        </span>

        <div className="rounded-lg border border-border bg-surface p-4 shadow-overlay">
          <Suspense fallback={<div className="h-20" aria-hidden />}>
            <VerifyEmail />
          </Suspense>
        </div>

        <p className="mt-4 text-2xs text-faint-foreground">
          <Link href="/dashboard" className="font-medium text-primary hover:underline">
            Go to the console
          </Link>
        </p>
      </div>
    </main>
  );
}
