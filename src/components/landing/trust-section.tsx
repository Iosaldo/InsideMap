import {
  FileClock,
  FlaskConical,
  KeyRound,
  Microscope,
  ShieldCheck,
  Waypoints,
  type LucideIcon,
} from "lucide-react";

import { Reveal } from "@/components/landing/reveal";
import { Section, SectionIntro } from "@/components/landing/section";

/**
 * Credibility without social proof.
 *
 * No logos, no customer counts, no compliance badges, no "trusted by" — none of
 * that is true yet, and an enterprise buyer verifies exactly those claims
 * first. What is true is the architecture, so that is what this section
 * argues: every principle below maps to something the codebase actually does
 * (evidence attached to signals, forecast values kept structurally distinct
 * from observed ones, an immutable audit log, role-scoped permissions).
 */

const PRINCIPLES: Array<{ icon: LucideIcon; title: string; description: string }> = [
  {
    icon: Microscope,
    title: "Evidence-backed decisions",
    description:
      "Every signal and recommendation carries the measurements it was built from — not just a conclusion.",
  },
  {
    icon: Waypoints,
    title: "Observed, detected, projected",
    description:
      "The platform never presents a model's projection as if it were a measured fact. The distinction is structural, not cosmetic.",
  },
  {
    icon: FlaskConical,
    title: "Controlled simulation",
    description:
      "Changes are tested against a model before they reach production, with uncertainty stated alongside every projection.",
  },
  {
    icon: FileClock,
    title: "Audit-friendly reasoning",
    description:
      "An immutable audit log records who acted on what, so decisions stay reconstructable long after the fact.",
  },
  {
    icon: KeyRound,
    title: "Scoped access control",
    description:
      "Role-based permissions govern who can view, acknowledge, approve or administer — down to individual actions.",
  },
  {
    icon: ShieldCheck,
    title: "Enterprise-ready architecture",
    description:
      "Built as a multi-tenant workspace with session-based authentication and scoped API credentials from the ground up.",
  },
];

export function TrustSection() {
  return (
    <Section id="trust">
      <SectionIntro
        eyebrow="Architectural credibility"
        title="Built to be trusted with how you operate."
        lede="No logos, no customer counts, no borrowed authority — the case for InsideMap is how it is put together."
      />

      <div className="mt-16 grid gap-x-10 gap-y-12 sm:grid-cols-2 lg:mt-20 lg:grid-cols-3">
        {PRINCIPLES.map((principle, i) => (
          <Reveal key={principle.title} delay={i * 70}>
            <principle.icon className="size-[1.125rem] text-primary" />
            <h3 className="mt-4 text-base font-semibold tracking-[-0.01em]">{principle.title}</h3>
            <p className="mt-2.5 max-w-sm text-sm leading-relaxed text-muted-foreground">
              {principle.description}
            </p>
          </Reveal>
        ))}
      </div>
    </Section>
  );
}
