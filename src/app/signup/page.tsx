import type { Metadata } from "next";
import Link from "next/link";

import { AuthShell } from "@/features/auth/auth-shell";
import { SignUpFlow } from "@/features/auth/sign-up-flow";

export const metadata: Metadata = {
  title: { absolute: "Create your workspace · InsideMap" },
  description: "Create an InsideMap workspace.",
  // Nothing here is worth indexing, and a registration form least of all.
  robots: { index: false, follow: false },
};

/** Reads no request state, but must never be served from a build-time cache. */
export const dynamic = "force-dynamic";

export default function SignUpPage() {
  return (
    <AuthShell
      title="Create your workspace"
      subtitle="An organisation, an owner account and the credentials to start sending events."
      footer={
        <p className="text-[0.8125rem] text-muted-foreground">
          Already have an account?{" "}
          <Link href="/login" className="font-medium text-primary hover:underline">
            Sign in
          </Link>
        </p>
      }
    >
      <SignUpFlow />
    </AuthShell>
  );
}
