import type { Metadata } from "next";
import Link from "next/link";

import { AuthShell } from "@/features/auth/auth-shell";
import { SignUpFlow } from "@/features/auth/sign-up-flow";
import { loginWithPlanNext, parsePaidPlan } from "@/lib/billing/plan-intent";

export const metadata: Metadata = {
  title: { absolute: "Create your workspace · InsideMap" },
  description: "Create an InsideMap workspace.",
  // Nothing here is worth indexing, and a registration form least of all.
  robots: { index: false, follow: false },
};

/** Reads `?plan=` from the pricing CTA, so it must not be served from a build-time cache. */
export const dynamic = "force-dynamic";

export default async function SignUpPage({
  searchParams,
}: {
  searchParams: Promise<{ plan?: string }>;
}) {
  const selectedPlan = parsePaidPlan((await searchParams).plan);
  const signInHref = selectedPlan ? loginWithPlanNext(selectedPlan) : "/login";

  return (
    <AuthShell
      title="Create your workspace"
      subtitle="An organisation, an owner account and the credentials to start sending events."
      footer={
        <p className="text-[0.8125rem] text-muted-foreground">
          Already have an account?{" "}
          <Link href={signInHref} className="font-medium text-primary hover:underline">
            Sign in
          </Link>
        </p>
      }
    >
      <SignUpFlow selectedPlan={selectedPlan} />
    </AuthShell>
  );
}
