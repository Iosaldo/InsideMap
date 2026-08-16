import Link from "next/link";
import { ArrowRight } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SignalVignette } from "@/features/marketing/signal-vignette";

/** Figures quoted from the dataset the console actually ships with. */
const DATASET = [
  { value: "10", label: "processes" },
  { value: "138", label: "events" },
  { value: "20", label: "signals" },
  { value: "8", label: "integrations" },
];

export function Hero() {
  return (
    <section className="relative overflow-hidden border-b border-border">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-grid [mask-image:radial-gradient(ellipse_at_50%_-10%,black,transparent_70%)]"
      />

      <div className="relative mx-auto grid w-full max-w-6xl gap-12 px-5 py-16 sm:px-6 sm:py-20 xl:grid-cols-[minmax(0,1fr)_minmax(0,0.95fr)] xl:items-center xl:gap-14">
        <div className="max-w-xl">
          <Badge variant="primary" className="gap-1.5">
            <span className="relative flex size-1.5">
              <span className="absolute inline-flex size-full animate-pulse-ring rounded-full bg-primary/60" />
              <span className="relative inline-flex size-1.5 rounded-full bg-primary" />
            </span>
            Preventive process intelligence
          </Badge>

          <h1 className="mt-5 text-balance text-[2.5rem] font-semibold leading-[1.05] tracking-[-0.035em] sm:text-5xl">
            Don’t wait for the problem.
            <span className="mt-1.5 block text-muted-foreground">
              Understand the risk before it becomes one.
            </span>
          </h1>

          <p className="mt-5 text-[0.9375rem] leading-relaxed text-muted-foreground">
            InsightOS observes operational events from your connected systems,
            builds a map of how work actually flows, detects emerging risk from
            evidence, simulates a change before you apply it, and hands you the
            decision with the measurements behind it.
          </p>

          <div className="mt-7 flex flex-wrap items-center gap-2.5">
            <Button asChild size="lg">
              <Link href="/dashboard">
                Open the console
                <ArrowRight />
              </Link>
            </Button>
            <Button asChild variant="outline" size="lg">
              <a href="#claims">See how it reasons</a>
            </Button>
          </div>

          <dl className="mt-9 flex flex-wrap gap-x-7 gap-y-3 border-t border-border pt-5">
            {DATASET.map((item) => (
              <div key={item.label}>
                <dt className="sr-only">{item.label}</dt>
                <dd className="numeric text-lg font-semibold leading-tight">{item.value}</dd>
                <p className="text-2xs text-faint-foreground">{item.label}</p>
              </div>
            ))}
          </dl>
          <p className="mt-3 text-2xs text-faint-foreground">
            The console runs against a deterministic demo dataset. No backend, no
            signup, nothing to install.
          </p>
        </div>

        <SignalVignette className="xl:justify-self-end xl:max-w-[26rem]" />
      </div>
    </section>
  );
}
