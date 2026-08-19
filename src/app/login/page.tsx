import { Suspense } from "react";
import type { Metadata } from "next";
<<<<<<< HEAD

import { BrandGlyph } from "@/components/common/brand-glyph";
import { LoginForm } from "@/features/auth/login-form";
=======
import { Radar } from "lucide-react";

import { SignInForm } from "@/features/auth/sign-in-form";
>>>>>>> origin/main

export const metadata: Metadata = {
  title: "Sign in",
  description: "Sign in to the InsightOS console.",
<<<<<<< HEAD
};

/**
 * Sign in.
 *
 * Outside the `(app)` group, so it renders without the authenticated shell —
 * there is no workspace to put a sidebar around until somebody has one.
 */
export default function LoginPage() {
  return (
    <main
      id="main"
      className="relative flex min-h-screen items-center justify-center overflow-hidden px-5 py-12"
    >
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-grid [mask-image:radial-gradient(ellipse_at_50%_40%,black,transparent_70%)]"
      />

      <div className="relative w-full max-w-sm">
        <div className="mb-7 flex items-center gap-2">
          <BrandGlyph />
          <span className="text-[0.8125rem] font-semibold tracking-[0.14em]">INSIGHTOS</span>
        </div>

        <h1 className="text-xl font-semibold tracking-[-0.02em]">Sign in</h1>
        <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
          Your role determines what this console lets you do, and every
          consequential action you take is recorded against your name.
        </p>

        {/*
          The form reads `?next=` to return the operator to the page they asked
          for, and a component that reads search params cannot be prerendered
          without a boundary to fall back to.
        */}
        <Suspense fallback={<div className="mt-7 h-56" />}>
          <LoginForm />
        </Suspense>
=======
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
          Access is granted per organization. If you have lost access, ask an owner or admin of
          your organization to restore it.
        </p>
>>>>>>> origin/main
      </div>
    </main>
  );
}
