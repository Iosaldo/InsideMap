import type { Metadata } from "next";
import Link from "next/link";
import { Check } from "lucide-react";

import { LandingFooter } from "@/components/landing/landing-footer";
import { LandingNav } from "@/components/landing/landing-nav";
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

export const metadata: Metadata = {
  title: "Pricing",
  description: "InsideMap plans: Free, Starter, Growth, Business and Enterprise. Limits the platform actually enforces.",
};

export default function PricingPage() {
  return (
    <div className="dark min-h-dvh bg-background text-foreground">
      <LandingNav />
      <main id="main" className="border-t border-border">
        <div className="mx-auto max-w-7xl px-6 py-20 lg:px-8 lg:py-28">
          <p className="eyebrow">Graphite &amp; Beacon</p>
          <h1 className="mt-3 max-w-3xl text-4xl font-semibold tracking-[-0.03em] text-balance lg:text-5xl">
            Capacity, identity and retention — priced like infrastructure.
          </h1>
          <p className="mt-5 max-w-2xl text-base leading-relaxed text-muted-foreground">
            The console never decides what you can create. Every seat, process, event and simulation
            limit is enforced by the API for your organization.
          </p>

          <div className="mt-16 grid gap-px overflow-hidden rounded-lg border border-border bg-border md:grid-cols-2 xl:grid-cols-5">
            {PLAN_CATALOGUE.map((plan) => (
              <PlanColumn key={plan.id} plan={plan} />
            ))}
          </div>

          <p className="mt-8 text-sm text-muted-foreground">{PRICE_TAX_NOTE}</p>

          <p className="mt-6 max-w-3xl text-sm leading-relaxed text-muted-foreground">
            Enterprise is a commercial contract, not a fifth SKU with a public price list.
            Essential / Scale packaging stays internal. Publicly: from €500/month, contact sales.
            Downgrades never delete data — they stop new writes past the new cap.
            There is no paid-plan trial — start on Free.
          </p>
        </div>
      </main>
      <LandingFooter />
    </div>
  );
}

function PlanColumn({ plan }: { plan: PlanCatalogueEntry }) {
  const href = planCtaHref(plan.id);
  const external = isExternalHref(href);

  return (
    <article
      className={cn(
        "flex h-full flex-col bg-card p-6 outline-none focus-visible:ring-2 focus-visible:ring-ring",
        plan.highlighted && "bg-surface-inset",
      )}
    >
      <div className="flex min-h-10 items-start justify-between gap-2">
        <h2 className="text-base font-semibold tracking-[-0.01em]">{plan.name}</h2>
        {plan.badge && (
          <span className="rounded-md border border-border px-1.5 py-0.5 text-2xs text-muted-foreground">
            {plan.badge}
          </span>
        )}
      </div>
      <p className="mt-4 text-3xl font-semibold tracking-[-0.03em]">
        {plan.monthlyLabel}
        {plan.id !== "enterprise" && plan.id !== "free" && (
          <span className="text-sm font-normal text-muted-foreground"> / month</span>
        )}
      </p>
      <p className="mt-3 text-sm leading-relaxed text-muted-foreground">{plan.blurb}</p>

      <ul className="mt-6 flex flex-1 flex-col gap-2.5 text-sm">
        {lines(plan).map((line) => (
          <li key={line} className="flex gap-2">
            <Check className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden />
            <span>{line}</span>
          </li>
        ))}
      </ul>

      <Button size="lg" variant={plan.highlighted ? "default" : "outline"} className="mt-8" asChild>
        <Link href={href} {...(external ? { target: "_blank", rel: "noreferrer" } : {})}>
          {plan.ctaLabel}
        </Link>
      </Button>
    </article>
  );
}

function lines(plan: PlanCatalogueEntry): string[] {
  return [
    plan.members === null ? "Custom users" : `${formatNumber(plan.members)} users`,
    plan.processes === null ? "Unlimited processes" : `${formatNumber(plan.processes)} processes`,
    plan.eventsPerMonth === null
      ? "Custom event volume"
      : `${formatNumber(plan.eventsPerMonth, { compact: true })} events / month`,
    plan.integrations === null
      ? "Unlimited integrations"
      : `${formatNumber(plan.integrations)} integrations`,
    plan.simulationsPerMonth === null
      ? "Unlimited simulations"
      : `${formatNumber(plan.simulationsPerMonth)} simulations / month`,
    `${formatNumber(plan.auditRetentionDays)}-day audit retention`,
    plan.apiAccess ? "API access" : "No first-party API access",
    plan.webhookAccess ? "Outbound webhooks" : "No outbound webhooks",
    plan.advancedRbac ? "Advanced RBAC" : "Basic roles",
    plan.sso ? "SSO / SAML and SCIM" : "No SSO or SCIM",
  ];
}
