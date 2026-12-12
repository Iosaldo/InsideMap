/**
 * Display catalogue for Free, Starter, Growth, Business and Enterprise.
 *
 * Enforcement lives in `backend/src/modules/entitlements/plan-limits.ts`.
 * Keep these numbers identical to that map. The console and the landing page
 * render from here; the API never reads this file.
 */

export type PlanId = "free" | "starter" | "growth" | "business" | "enterprise";

export type CommercialKind = "free" | "selfServe" | "contactSales";

export interface PlanCatalogueEntry {
  id: PlanId;
  name: string;
  commercial: CommercialKind;
  monthlyLabel: string;
  /**
   * Reserved for a later annual toggle. The console does not offer yearly
   * prices today, so this stays null and must not be rendered.
   */
  yearlyLabel: string | null;
  blurb: string;
  highlighted: boolean;
  badge: string | null;
  ctaLabel: string;
  members: number | null;
  processes: number | null;
  eventsPerMonth: number | null;
  eventsPerMinute: number;
  integrations: number | null;
  simulationsPerMonth: number | null;
  auditRetentionDays: number;
  apiAccess: boolean;
  webhookAccess: boolean;
  advancedRbac: boolean;
  sso: boolean;
  scim: boolean;
  customRoles: boolean;
}

export const PLAN_CATALOGUE: readonly PlanCatalogueEntry[] = [
  {
    id: "free",
    name: "Free",
    commercial: "free",
    monthlyLabel: "€0",
    yearlyLabel: null,
    blurb: "Product discovery, testing and a small proof of concept.",
    highlighted: false,
    badge: null,
    ctaLabel: "Start free",
    members: 2,
    processes: 3,
    eventsPerMonth: 1_000,
    eventsPerMinute: 30,
    integrations: 2,
    simulationsPerMonth: 3,
    auditRetentionDays: 7,
    apiAccess: false,
    webhookAccess: false,
    advancedRbac: false,
    sso: false,
    scim: false,
    customRoles: false,
  },
  {
    id: "starter",
    name: "Starter",
    commercial: "selfServe",
    monthlyLabel: "€19",
    yearlyLabel: null,
    blurb: "A working team with standard detection, API access and webhooks.",
    highlighted: false,
    badge: null,
    ctaLabel: "Start Starter",
    members: 5,
    processes: 15,
    eventsPerMonth: 25_000,
    eventsPerMinute: 120,
    integrations: 5,
    simulationsPerMonth: 25,
    auditRetentionDays: 90,
    apiAccess: true,
    webhookAccess: true,
    advancedRbac: false,
    sso: false,
    scim: false,
    customRoles: false,
  },
  {
    id: "growth",
    name: "Growth",
    commercial: "selfServe",
    monthlyLabel: "€49",
    yearlyLabel: null,
    blurb: "Advanced detection, RBAC and analytics for a scaled operation.",
    highlighted: true,
    badge: "Recommended",
    ctaLabel: "Start Growth",
    members: 20,
    processes: 100,
    eventsPerMonth: 250_000,
    eventsPerMinute: 600,
    integrations: 15,
    simulationsPerMonth: null,
    auditRetentionDays: 365,
    apiAccess: true,
    webhookAccess: true,
    advancedRbac: true,
    sso: false,
    scim: false,
    customRoles: false,
  },
  {
    id: "business",
    name: "Business",
    commercial: "selfServe",
    monthlyLabel: "€149",
    yearlyLabel: null,
    blurb: "Higher volume and more seats when Growth is no longer enough.",
    highlighted: false,
    badge: null,
    ctaLabel: "Start Business",
    members: 50,
    processes: 250,
    eventsPerMonth: 1_000_000,
    eventsPerMinute: 2_000,
    integrations: 30,
    simulationsPerMonth: null,
    auditRetentionDays: 365,
    apiAccess: true,
    webhookAccess: true,
    advancedRbac: true,
    sso: false,
    scim: false,
    customRoles: false,
  },
  {
    id: "enterprise",
    name: "Enterprise",
    commercial: "contactSales",
    monthlyLabel: "From €500",
    yearlyLabel: null,
    blurb: "Custom scale and security. Contracts, not a package.",
    highlighted: false,
    badge: "Custom scale and security",
    ctaLabel: "Contact Sales",
    members: null,
    processes: null,
    eventsPerMonth: null,
    eventsPerMinute: 6_000,
    integrations: null,
    simulationsPerMonth: null,
    auditRetentionDays: 730,
    apiAccess: true,
    webhookAccess: true,
    advancedRbac: true,
    sso: true,
    scim: true,
    customRoles: true,
  },
];

const BY_ID = Object.fromEntries(PLAN_CATALOGUE.map((plan) => [plan.id, plan])) as Record<
  PlanId,
  PlanCatalogueEntry
>;

export function planById(id: string): PlanCatalogueEntry {
  if (id === "free" || id === "starter" || id === "growth" || id === "business" || id === "enterprise") {
    return BY_ID[id];
  }
  if (id === "trial") return BY_ID.free;
  return BY_ID.free;
}

export function planCtaHref(plan: PlanId): string {
  if (plan === "free") return "/signup";
  if (plan === "enterprise") {
    const sales = process.env.NEXT_PUBLIC_SALES_URL?.trim();
    return sales || "/sales";
  }
  return `/signup?plan=${plan}`;
}

export function isExternalHref(href: string): boolean {
  return href.startsWith("http://") || href.startsWith("https://");
}

/**
 * Shown under catalogue prices. Automatic tax (Stripe Tax) is a backend flag
 * and off by default, so this must not promise that VAT is calculated.
 */
export const PRICE_TAX_NOTE =
  "Prices exclude applicable taxes. Impostos aplicáveis podem ser adicionados no checkout.";

export function lowestPlanForFeature(feature: "apiAccess" | "webhookAccess" | "advancedRbac" | "sso"): PlanId {
  const match = PLAN_CATALOGUE.find((plan) => plan[feature]);
  return match?.id ?? "enterprise";
}
