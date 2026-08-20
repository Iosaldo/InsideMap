import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowRight, Radar } from "lucide-react";

import { getSession } from "@/lib/auth/server";

export const metadata: Metadata = {
  title: "Preventive Process Intelligence",
  description: "Understand operational risk before it becomes a problem.",
};

export default async function RootPage() {
  if (await getSession()) redirect("/dashboard");

  return (
    <main className="flex min-h-dvh items-center bg-background px-6 py-16">
      <div className="mx-auto w-full max-w-5xl">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <span className="flex size-9 items-center justify-center rounded-lg border border-border bg-surface-inset">
            <Radar className="size-5 text-primary" />
          </span>
          InsightOS
        </div>

        <div className="max-w-2xl py-24">
          <p className="mb-4 text-xs font-medium uppercase tracking-[0.18em] text-primary">
            Preventive process intelligence
          </p>
          <h1 className="text-4xl font-semibold tracking-tight text-foreground sm:text-6xl">
            See operational risk before it becomes a problem.
          </h1>
          <p className="mt-6 max-w-xl text-base leading-7 text-muted-foreground">
            Map your processes, detect emerging signals and simulate changes before they reach
            your customers.
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-4">
            <Link
              href="/login"
              className="inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
            >
              Open console
              <ArrowRight className="size-4" />
            </Link>
            <Link href="/signup" className="text-sm font-medium text-muted-foreground hover:text-foreground">
              Create a workspace
            </Link>
          </div>
        </div>
      </div>
    </main>
  );
}
