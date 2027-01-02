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

/**
 * `examples` are connectors with a registered adapter — the pipeline can
 * normalize their payloads today. `planned` are catalogued and waiting on
 * production environment variables. They stay unreadable until an adapter
 * exists, so they are labelled apart from the ones that can be connected.
 *
 * Keep this in step with `backend/src/modules/integrations/catalogue.ts` and the
 * adapters registered in `app.module.ts`. The console derives availability from
 * the registry at runtime; this page cannot, so it is the one place the two can
 * drift — which is exactly why the distinction is drawn here rather than hidden.
 */
const CATEGORIES = [
  { label: "Payments", examples: ["Stripe"], planned: [] as string[] },
  { label: "Databases", examples: ["PostgreSQL"], planned: [] as string[] },
  { label: "Development", examples: ["GitHub"], planned: [] as string[] },
  { label: "Communication", examples: ["Slack"], planned: ["Microsoft Teams"] },
  { label: "Productivity", examples: [], planned: ["Jira", "Notion", "Google Workspace"] },
  {
    label: "Cloud",
    examples: ["OpenTelemetry traces", "OpenLLMetry", "Any provider via the generic collector"],
    planned: [] as string[],
  },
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

              {category.examples.length > 0 && (
                <>
                  <p className="eyebrow mt-3">Available today</p>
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
                </>
              )}

              {category.planned.length > 0 && (
                <>
                  <p className="eyebrow mt-3">Waiting for environment</p>
                  <ul className="mt-2.5 flex flex-wrap gap-1.5">
                    {category.planned.map((example) => (
                      <li
                        key={example}
                        className="rounded border border-dashed border-border px-2 py-1 text-xs text-faint-foreground"
                      >
                        {example}
                      </li>
                    ))}
                  </ul>
                </>
              )}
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
          generic collector. Connectors under{" "}
          <span className="font-medium text-foreground">Available today</span> can be connected and
          will receive events now; those under{" "}
          <span className="font-medium text-foreground">Waiting for environment</span> are
          catalogued and waiting on production credentials. InsideMap will not let you connect one
          until it can read their events.
        </p>
      </Reveal>
    </Section>
  );
}
