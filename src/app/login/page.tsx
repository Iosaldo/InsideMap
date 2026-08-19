import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { Radar } from "lucide-react";

import { SignInForm } from "@/features/auth/sign-in-form";

export const metadata: Metadata = {
  title: "Sign in",
  description: "Sign in to the InsightOS console.",
  // A sign-in page has nothing worth indexing and every reason not to be.
  robots: { index: false, follow: false },
};

/**
 * The one page reachable without a session.
 *
 * Rendered dynamically: it reads the `next` and `resume` parameters, and a
 * statically cached login page is one that can be served to a person whose
 * session state has since changed.
 */
export const dynamic = "force-dynamic";

export default function LoginPage() {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-background px-4 py-10">
      <div className="w-full max-w-[22rem]">
        <div className="mb-6 flex flex-col items-center gap-2 text-center">
          <span className="flex size-9 items-center justify-center rounded-lg border border-border bg-surface-inset">
            <Radar className="size-5 text-primary" />
          </span>
          <h1 className="text-base font-semibold tracking-tight">InsightOS</h1>
          <p className="text-xs text-muted-foreground">
            Preventive process intelligence. Sign in to reach your console.
          </p>
        </div>

        <div className="rounded-lg border border-border bg-surface p-4 shadow-overlay">
          {/* `useSearchParams` needs a boundary; without one the whole route
              opts out of static rendering with a build-time warning. */}
          <Suspense fallback={<div className="h-48" aria-hidden />}>
            <SignInForm />
          </Suspense>
        </div>

        <p className="mt-4 text-center text-2xs text-faint-foreground">
          New here?{" "}
          <Link href="/signup" className="font-medium text-primary hover:underline">
            Create a workspace
          </Link>
        </p>

        <p className="mt-2 text-center text-2xs text-faint-foreground">
          Joining an existing organization? Ask one of its owners or admins to add you.
        </p>
      </div>
    </main>
  );
}
