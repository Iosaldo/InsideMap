import { Plug } from "lucide-react";

import { Reveal } from "@/components/landing/reveal";
import { Section, SectionIntro } from "@/components/landing/section";

/**
 * Mirrors the real connector catalogue — `INTEGRATION_CATEGORIES` in
 * `lib/api/integrations.api.ts` — and the connectors actually modelled in the
 * workspace data. Vendor names are labelled as examples,
 * and the closing note says plainly that this reflects the catalogue today
 * rather than a certified or exhaustive list.
 *
 * This is the section where a landing page is most tempted to lie. A buyer who
 * finds one integration here that does not exist will assume the rest are
 * decorative too.
 */

const CATEGORIES = [
  { label: "Payments", examples: ["Stripe"] },
  { label: "Databases", examples: ["PostgreSQL"] },
  { label: "Development", examples: ["GitHub"] },
  { label: "Communication", examples: ["Slack", "Microsoft Teams"] },
  { label: "Productivity", examples: ["Jira", "Notion", "Google Workspace"] },
  { label: "Cloud", examples: ["Any provider via the generic collector"] },
];

export function EnterpriseSystems() {
  return (
    <Section id="enterprise" tone="sunken">
      <SectionIntro
        eyebrow="Enterprise systems"
        title="Your systems stay. InsideMap connects the intelligence between them."
        lede="InsideMap sits above the stack you already run, reading operational events rather than replacing the systems that produce them."
      />

      <div className="mt-16 grid gap-3 sm:grid-cols-2 lg:mt-20 lg:grid-cols-3">
        {CATEGORIES.map((category, i) => (
          <Reveal key={category.label} delay={i * 70}>
            <div className="h-full rounded-xl border border-border bg-surface p-6">
              <p className="text-base font-semibold tracking-[-0.01em]">{category.label}</p>
              <p className="eyebrow mt-3">Examples</p>
              <ul className="mt-2.5 flex flex-wrap gap-1.5">
                {category.examples.map((example) => (
                  <li
                    key={example}
                    className="rounded border border-border bg-surface-inset px-2 py-1 text-xs text-muted-foreground"
                  >
                    {example}
                  </li>
                ))}
              </ul>
            </div>
          </Reveal>
        ))}
      </div>

      <Reveal
        delay={480}
        className="mt-3 flex flex-wrap items-start gap-3 rounded-xl border border-border bg-surface p-6"
      >
        <Plug className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <p className="max-w-3xl flex-1 text-sm leading-relaxed text-muted-foreground">
          <span className="font-medium text-foreground">Looking for something not listed here? </span>
          InsideMap ingests any system that can emit webhooks or expose a polling API through its
          generic collector. The categories and examples above reflect the connectors available in
          the InsideMap catalogue today — not a fixed or exhaustive list.
        </p>
      </Reveal>
    </Section>
  );
}
