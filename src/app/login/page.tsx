import { Suspense } from "react";
import type { Metadata } from "next";

import { BrandGlyph } from "@/components/common/brand-glyph";
import { LoginForm } from "@/features/auth/login-form";

export const metadata: Metadata = {
  title: "Sign in",
  description: "Sign in to the InsightOS console.",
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
      </div>
    </main>
  );
}
