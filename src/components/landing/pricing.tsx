import Link from "next/link";
import { Check } from "lucide-react";

import { Reveal } from "@/components/landing/reveal";
import { Section, SectionIntro, ctaClass } from "@/components/landing/section";
import { Button } from "@/components/ui/button";
import {
  PLAN_CATALOGUE,
  PRICE_TAX_NOTE,
  isExternalHref,
  planCtaHref,
  type PlanCatalogueEntry,
} from "@/lib/plans";
import { formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";

export function Pricing() {
  return (
    <Section id="pricing" tone="sunken">
      <SectionIntro
        eyebrow="Plans"
        title="Start free. Grow when the operation needs it."
        lede="These are the limits the API enforces. Growth is the recommended path for a scaled process intelligence programme. Enterprise is a contract."
      />

      <div className="mt-16 grid gap-px overflow-hidden rounded-xl border border-border bg-border md:grid-cols-2 lg:mt-20 xl:grid-cols-5">
        {PLAN_CATALOGUE.map((plan, i) => (
          <Reveal key={plan.id} delay={i * 60} className="bg-surface">
            <PlanCard plan={plan} />
          </Reveal>
        ))}
      </div>

      <p className="mt-8 text-center text-sm text-muted-foreground">{PRICE_TAX_NOTE}</p>
      <p className="mt-3 text-center text-sm text-muted-foreground">
        <Link href="/pricing" className="underline-offset-4 hover:underline">
          Full comparison
        </Link>
      </p>
    </Section>
  );
}

function PlanCard({ plan }: { plan: PlanCatalogueEntry }) {
  const href = planCtaHref(plan.id);
  const external = isExternalHref(href);

  return (
    <article className={cn("flex h-full flex-col p-7", plan.highlighted && "bg-surface-inset/60")}>
      <div className="flex items-center gap-2">
        <h3 className="text-base font-semibold tracking-[-0.01em]">{plan.name}</h3>
        {plan.badge && (
          <span className="rounded-md border border-border px-1.5 py-0.5 text-2xs text-muted-foreground">
            {plan.badge}
          </span>
        )}
      </div>
      <p className="mt-3 text-2xl font-semibold tracking-[-0.02em]">
        {plan.monthlyLabel}
        {plan.id !== "enterprise" && plan.id !== "free" && (
          <span className="text-sm font-normal text-muted-foreground"> / month</span>
        )}
      </p>
      <p className="mt-2.5 text-sm leading-relaxed text-muted-foreground">{plan.blurb}</p>

      <ul className="mt-6 flex flex-1 flex-col gap-2.5">
        {compact(plan).map((line) => (
          <li key={line} className="flex gap-2 text-sm leading-snug">
            <Check className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden />
            <span>{line}</span>
          </li>
        ))}
      </ul>

      <Button size="lg" variant={plan.highlighted ? "default" : "outline"} className={cn(ctaClass, "mt-8")} asChild>
        <Link href={href} {...(external ? { target: "_blank", rel: "noreferrer" } : {})}>
          {plan.ctaLabel}
        </Link>
      </Button>
    </article>
  );
}

function compact(plan: PlanCatalogueEntry): string[] {
  return [
    plan.members === null ? "Custom users" : `${formatNumber(plan.members)} users`,
    plan.eventsPerMonth === null
      ? "Custom event volume"
      : `${formatNumber(plan.eventsPerMonth, { compact: true })} events/month`,
    plan.simulationsPerMonth === null
      ? "Unlimited simulations"
      : `${formatNumber(plan.simulationsPerMonth)} simulations/month`,
    plan.sso ? "SSO, SCIM, custom roles" : plan.advancedRbac ? "Advanced RBAC" : "Standard detection",
  ];
}
