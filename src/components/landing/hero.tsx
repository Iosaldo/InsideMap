import Link from "next/link";
import { ArrowRight, MoveDown } from "lucide-react";

import { HeroPrism } from "@/components/landing/hero-prism";
import { HeroVisual } from "@/components/landing/hero-visual";
import { ctaClass } from "@/components/landing/section";
import { Button } from "@/components/ui/button";

/**
 * Above the fold, and nothing more than the brief allows: category, headline,
 * one paragraph, two actions, one product visual.
 *
 * The copy is centred and the visual runs the full container width. That is the
 * deliberate inversion of the old layout, which put a dense panel beside the
 * headline and left neither enough room — the headline wrapped to five lines in
 * a 475px column while the product visual was squeezed into four 155px cards.
 * A reader gets one idea here, not ten.
 */
export function Hero() {
  return (
    <section className="relative overflow-hidden">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 z-0 h-[600px] [mask-image:linear-gradient(to_bottom,black_58%,transparent)]"
      >
        <HeroPrism />
      </div>

      <div className="relative z-10 mx-auto max-w-7xl px-6 pb-20 pt-20 lg:px-8 lg:pb-28 lg:pt-28">
        <div className="mx-auto max-w-[68rem] text-center">
          <p className="eyebrow text-primary">Preventive Process Intelligence</p>

          {/* Sized so each clause holds its own line at every breakpoint — the
              measured widths of these two strings, not a guess. A headline that
              wraps mid-clause reads as an accident. */}
          <h1 className="mt-5 text-[2.125rem] font-semibold leading-[1.08] tracking-[-0.03em] text-foreground sm:text-[2.75rem] sm:leading-[1.06] lg:text-[3.25rem] xl:text-[4rem]">
            Know where your operation is at risk{" "}
            <span className="block text-muted-foreground">before it becomes a problem.</span>
          </h1>

          <p className="mx-auto mt-7 max-w-2xl text-lg leading-8 text-muted-foreground lg:text-xl lg:leading-9">
            InsideMap connects to the systems that run your organisation, maps how work actually
            flows, detects emerging operational risk, explains what is driving it, and helps your
            teams test the right action before making the change.
          </p>

          <div className="mt-10 flex flex-col items-center justify-center gap-3 sm:flex-row">
            <Button size="lg" className={ctaClass} asChild>
              <Link href="/signup">
                Explore InsideMap
                <ArrowRight className="size-4" />
              </Link>
            </Button>
            <Button variant="outline" size="lg" className={ctaClass} asChild>
              <a href="#how-it-works">
                See how it works
                <MoveDown className="size-4" />
              </a>
            </Button>
          </div>
        </div>

        <div className="mt-16 lg:mt-20">
          <HeroVisual />
        </div>
      </div>
    </section>
  );
}
