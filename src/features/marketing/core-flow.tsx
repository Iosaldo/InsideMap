import Link from "next/link";
import { ArrowRight } from "lucide-react";

import { Section } from "@/features/marketing/section";

/**
 * The product is one journey, and every surface is a step in it. Each stage
 * links to the surface that owns it, so the section doubles as a way in.
 */
const STAGES = [
  {
    title: "Observe",
    href: "/events",
    route: "/events",
    body: "Operational events arrive from connected systems, normalised into one vocabulary and traced by correlation id so a run reads in order.",
  },
  {
    title: "Detect",
    href: "/signals",
    route: "/signals",
    body: "Detectors compare each window against an EWMA baseline. Two gates — minimum sample size and minimum effect size — decide whether anything is worth your attention.",
  },
  {
    title: "Explain",
    href: "/signals",
    route: "/signals/[id]",
    body: "Every signal opens onto its evidence ledger, then its ranked hypotheses, each with the check that would confirm or kill it.",
  },
  {
    title: "Locate",
    href: "/process-map",
    route: "/process-map",
    body: "Follow the signal into the process it belongs to: topology, per-step contribution and the timeline of what changed around it.",
  },
  {
    title: "Simulate",
    href: "/simulations",
    route: "/simulations",
    body: "Move capacity, routing or batch size and watch the prediction respond — with the assumption list beside the result, never behind it.",
  },
  {
    title: "Decide",
    href: "/recommendations",
    route: "/recommendations",
    body: "Approve or reject a proposal against its evidence, its projection and its risks. The decision and its reasoning become an audit record.",
  },
];

export function CoreFlow() {
  return (
    <Section
      id="flow"
      eyebrow="The core flow"
      title="From an event nobody noticed to a decision somebody signed"
      lead="One journey, six stages. Nothing in the product exists outside it."
    >
      <ol className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {STAGES.map((stage, index) => (
          <li key={stage.title}>
            <Link
              href={stage.href}
              className="group flex h-full flex-col rounded-lg border border-border bg-card p-4 transition-colors hover:border-border-strong hover:bg-accent/40"
            >
              <div className="flex items-center gap-2.5">
                <span className="numeric flex size-6 shrink-0 items-center justify-center rounded-md border border-border bg-surface-sunken text-2xs font-semibold text-muted-foreground">
                  {index + 1}
                </span>
                <span className="text-[0.8125rem] font-semibold tracking-[-0.01em]">
                  {stage.title}
                </span>
                <ArrowRight className="ml-auto size-3.5 text-faint-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-primary" />
              </div>

              <p className="mt-3 flex-1 text-xs leading-relaxed text-muted-foreground">
                {stage.body}
              </p>

              <p className="mt-3 font-mono text-2xs text-faint-foreground">{stage.route}</p>
            </Link>
          </li>
        ))}
      </ol>

      <p className="mt-4 text-xs leading-relaxed text-muted-foreground">
        Acknowledging a signal updates immediately — it is reversible and low
        stakes. Approving a recommendation does not: it is a consequential,
        audited decision, and showing it as done before the server agrees would be
        a lie in exactly the place where the product&rsquo;s credibility is
        decided.
      </p>
    </Section>
  );
}
