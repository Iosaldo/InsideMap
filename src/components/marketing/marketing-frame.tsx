import type { ReactNode } from "react";
import Link from "next/link";

import { BackToTop } from "@/components/legal/back-to-top";
import { LandingFooter } from "@/components/landing/landing-footer";
import { LandingNav } from "@/components/landing/landing-nav";

export function MarketingFrame({
  kicker,
  title,
  lede,
  crumb,
  children,
}: {
  kicker: string;
  title: string;
  lede: string;
  crumb: string;
  children: ReactNode;
}) {
  return (
    <div className="dark min-h-dvh bg-background text-foreground">
      <LandingNav />
      <main id="main" className="border-t border-border">
        <div className="mx-auto max-w-7xl px-6 py-10 lg:px-8 lg:py-14">
          <nav aria-label="Breadcrumb" className="text-xs text-muted-foreground">
            <ol className="flex flex-wrap items-center gap-1.5">
              <li>
                <Link href="/" className="hover:text-foreground">
                  Home
                </Link>
              </li>
              <li aria-hidden>/</li>
              <li className="text-foreground">{crumb}</li>
            </ol>
          </nav>
          <p className="eyebrow mt-8">{kicker}</p>
          <h1 className="mt-3 max-w-3xl text-4xl font-semibold tracking-[-0.03em] text-balance">{title}</h1>
          <p className="mt-4 max-w-2xl text-base leading-relaxed text-muted-foreground">{lede}</p>
          <div className="mt-12">{children}</div>
        </div>
      </main>
      <LandingFooter />
      <BackToTop />
    </div>
  );
}
