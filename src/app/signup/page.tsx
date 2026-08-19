import type { Metadata } from "next";
import Link from "next/link";
import { Radar } from "lucide-react";

import { SignUpFlow } from "@/features/auth/sign-up-flow";

export const metadata: Metadata = {
  title: "Create an account",
  description: "Create an InsightOS workspace.",
  // Nothing here is worth indexing, and a registration form least of all.
  robots: { index: false, follow: false },
};

/** Reads no request state, but must never be served from a build-time cache. */
export const dynamic = "force-dynamic";

export default function SignUpPage() {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-background px-4 py-10">
      <div className="w-full max-w-[24rem]">
        <div className="mb-6 flex flex-col items-center gap-2 text-center">
          <span className="flex size-9 items-center justify-center rounded-lg border border-border bg-surface-inset">
            <Radar className="size-5 text-primary" />
          </span>
          <h1 className="text-base font-semibold tracking-tight">Create your workspace</h1>
          <p className="text-xs text-muted-foreground">
            An organization, an owner account and the credentials to start sending events.
          </p>
        </div>

        <div className="rounded-lg border border-border bg-surface p-4 shadow-overlay">
          <SignUpFlow />
        </div>

        <p className="mt-4 text-center text-2xs text-faint-foreground">
          Already have an account?{" "}
          <Link href="/login" className="font-medium text-primary hover:underline">
            Sign in
          </Link>
        </p>
      </div>
    </main>
  );
}
