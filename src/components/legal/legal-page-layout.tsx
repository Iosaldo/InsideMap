import type { ReactNode } from "react";
import Link from "next/link";

import { BackToTop } from "@/components/legal/back-to-top";
import { LandingFooter } from "@/components/landing/landing-footer";
import { LandingNav } from "@/components/landing/landing-nav";
import { LastUpdated } from "@/components/legal/last-updated";
import { LegalSidebar } from "@/components/legal/legal-sidebar";
import { PlaceholderText } from "@/components/legal/placeholder-text";
import type { LegalDocument } from "@/lib/legal/documents";

export function LegalPageLayout({
  document,
  extra,
}: {
  document: LegalDocument;
  extra?: ReactNode;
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
              <li className="text-foreground">{document.title}</li>
            </ol>
          </nav>

          <p className="eyebrow mt-8">{document.kicker}</p>
          <h1 className="mt-3 max-w-3xl text-4xl font-semibold tracking-[-0.03em] text-balance">{document.title}</h1>
          <p className="mt-4 max-w-2xl text-base leading-relaxed text-muted-foreground">{document.description}</p>
          <LastUpdated iso={document.updated} className="mt-4" />

          <div className="mt-12 grid gap-12 lg:grid-cols-[220px_minmax(0,1fr)]">
            <LegalSidebar blocks={document.blocks} />
            <article className="min-w-0 max-w-3xl">
              {document.blocks.map((block) => (
                <section key={block.id} id={block.id} className="scroll-mt-28 border-t border-border py-8 first:border-t-0 first:pt-0">
                  <h2 className="text-lg font-semibold tracking-[-0.02em]">{block.title}</h2>
                  <div className="mt-3 space-y-3 text-sm leading-relaxed text-muted-foreground">
                    {block.paragraphs.map((paragraph) => (
                      <p key={paragraph}>
                        <PlaceholderText text={paragraph} />
                      </p>
                    ))}
                  </div>
                </section>
              ))}
              {extra}
            </article>
          </div>
        </div>
      </main>
      <LandingFooter />
      <BackToTop />
    </div>
  );
}
