import Link from "next/link";
import { ArrowRight } from "lucide-react";

import { Reveal } from "@/components/landing/reveal";
import { ctaClass } from "@/components/landing/section";
import { Button } from "@/components/ui/button";

/** Confident, not desperate: one statement, two actions, no countdown. */
export function FinalCta() {
  return (
    <section className="border-t border-border">
      <div className="mx-auto max-w-7xl px-6 py-24 lg:px-8 lg:py-32">
        <Reveal className="relative overflow-hidden rounded-2xl border border-border bg-surface px-6 py-20 text-center sm:px-12 sm:py-24">
          <div aria-hidden className="beacon-glow pointer-events-none absolute inset-0" />

          <div className="relative mx-auto max-w-2xl">
            <h2 className="text-[2rem] font-semibold leading-[1.1] tracking-[-0.022em] text-foreground sm:text-[2.5rem] lg:text-[3rem]">
              See what your operation is telling you.
            </h2>
            <p className="mx-auto mt-6 max-w-xl text-base leading-relaxed text-muted-foreground lg:text-lg lg:leading-8">
              Connect your operational signals. Understand how work actually flows. Identify
              emerging risk before it becomes a business problem.
            </p>
            <div className="mt-10 flex flex-col items-center justify-center gap-3 sm:flex-row">
              <Button size="lg" className={ctaClass} asChild>
                <Link href="/signup">
                  Explore InsideMap
                  <ArrowRight className="size-4" />
                </Link>
              </Button>
              <Button variant="outline" size="lg" className={ctaClass} asChild>
                <Link href="/signup">Request access</Link>
              </Button>
            </div>
          </div>
        </Reveal>
      </div>
    </section>
  );
}
