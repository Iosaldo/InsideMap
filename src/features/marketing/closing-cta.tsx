import Link from "next/link";
import { ArrowRight } from "lucide-react";

import { Button } from "@/components/ui/button";

export function ClosingCta() {
  return (
    <section className="relative overflow-hidden border-b border-border">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-grid [mask-image:radial-gradient(ellipse_at_50%_120%,black,transparent_70%)]"
      />

      <div className="relative mx-auto w-full max-w-2xl px-5 py-20 text-center sm:px-6">
        <h2 className="text-2xl font-semibold tracking-[-0.022em] sm:text-3xl">
          Start where an operator would start
        </h2>
        <p className="mx-auto mt-3 max-w-lg text-sm leading-relaxed text-muted-foreground">
          The overview opens on the state of the estate, the risks emerging inside
          it, and the actions waiting on a decision. Every number on it can be
          followed back to the events it came from.
        </p>

        <div className="mt-7 flex flex-wrap items-center justify-center gap-2.5">
          <Button asChild size="lg">
            <Link href="/dashboard">
              Open the console
              <ArrowRight />
            </Link>
          </Button>
          <Button asChild variant="outline" size="lg">
            <Link href="/signals">Go straight to signals</Link>
          </Button>
        </div>
      </div>
    </section>
  );
}
