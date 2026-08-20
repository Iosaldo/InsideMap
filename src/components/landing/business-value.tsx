import { CircleCheckBig, FlaskConical, Microscope, Radar, type LucideIcon } from "lucide-react";

import { Reveal } from "@/components/landing/reveal";
import { Section, SectionIntro } from "@/components/landing/section";

/**
 * Four outcomes, no metrics.
 *
 * The obvious move here is a row of percentages — "42% fewer incidents" — and
 * it is the one thing this section must not do: nothing in the product
 * substantiates a number like that, and a COO who spots one invented figure
 * stops believing the rest of the page. The claims below are things the
 * platform structurally does.
 */

const OUTCOMES: Array<{ icon: LucideIcon; title: string; description: string }> = [
  {
    icon: Radar,
    title: "Detect risk earlier",
    description:
      "Identify emerging operational problems while they are still drift, not yet an incident — and still cheap to act on.",
  },
  {
    icon: Microscope,
    title: "Understand the cause",
    description:
      "Move from symptoms to evidence-backed explanations, with the measurement behind every statement.",
  },
  {
    icon: FlaskConical,
    title: "Test before changing",
    description:
      "Simulate operational changes against the model before they reach production, with the uncertainty stated.",
  },
  {
    icon: CircleCheckBig,
    title: "Act with confidence",
    description:
      "Give decision-makers recommendations they can interrogate, not conclusions they have to take on trust.",
  },
];

export function BusinessValue() {
  return (
    <Section>
      <SectionIntro
        eyebrow="Why it matters"
        title="Built around outcomes, not feature counts."
      />

      <div className="mt-16 grid gap-px overflow-hidden rounded-xl border border-border bg-border sm:grid-cols-2 lg:mt-20 lg:grid-cols-4">
        {OUTCOMES.map((outcome, i) => (
          <Reveal key={outcome.title} delay={i * 80} className="bg-surface">
            <div className="flex h-full flex-col p-7">
              <span className="flex size-10 items-center justify-center rounded-lg border border-border bg-surface-inset">
                <outcome.icon className="size-[1.125rem] text-primary" />
              </span>
              <h3 className="mt-5 text-base font-semibold tracking-[-0.01em]">{outcome.title}</h3>
              <p className="mt-2.5 text-sm leading-relaxed text-muted-foreground">
                {outcome.description}
              </p>
            </div>
          </Reveal>
        ))}
      </div>
    </Section>
  );
}
