import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";

import { AuthShell } from "@/features/auth/auth-shell";
import { SignInForm } from "@/features/auth/sign-in-form";

export const metadata: Metadata = {
  title: { absolute: "Sign in · InsideMap" },
  description: "Sign in to the InsideMap console.",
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
    <AuthShell
      title="Sign in to InsideMap"
      subtitle="Use the work account your organisation's owner or admin created for you."
      footer={
        <div className="space-y-2.5">
          <p className="text-[0.8125rem] text-muted-foreground">
            Don&rsquo;t have a workspace yet?{" "}
            <Link href="/signup" className="font-medium text-primary hover:underline">
              Create one
            </Link>
          </p>
          <p className="text-xs text-faint-foreground">
            Joining an existing organisation? Ask one of its owners or admins to add you.
          </p>
        </div>
      }
    >
      {/* `useSearchParams` needs a boundary; without one the whole route opts
          out of static rendering with a build-time warning. */}
      <Suspense fallback={<div className="h-64" aria-hidden />}>
        <SignInForm />
      </Suspense>
    </AuthShell>
  );
}
