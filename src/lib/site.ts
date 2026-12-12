/**
 * Public site facts. Legal pages, the footer and the contact form read from here.
 *
 * Values that start with "TODO:" are not real. Do not publish them as if they were.
 * Replace a placeholder in this file only — pages should not hardcode the same fact again.
 */

export const SITE = {
  productName: "InsideMap",
  /** Public marketing origin. Override when a canonical URL exists. */
  websiteUrl: process.env.NEXT_PUBLIC_SITE_URL?.trim() || "TODO: public website URL",
  company: {
    /** PLACEHOLDER — not a real legal name. Replace here only when the entity exists. */
    legalName: "TODO: legal entity name",
    address: "TODO: registered address",
    /** PLACEHOLDER — not a real NIF/VAT ID. */
    vatId: "TODO: NIF / VAT number",
    country: "TODO: country of establishment",
  },
  emails: {
    support: "insidemapsuporte@gmail.com",
    privacy: "TODO: privacy email",
    sales: "TODO: commercial email",
    security: "TODO: security contact email",
  },
  /** ISO date shown as "last updated" on legal documents. */
  policiesUpdated: "2026-09-24",
  legal: {
    governingLaw: "TODO: governing law and competent courts",
    /** PLACEHOLDER — no refund policy has been published. Do not invent one. */
    refundPolicy: "TODO: refund policy (not defined)",
    /** PLACEHOLDER. Product: no paid trial; organisations evaluate on Free. */
    trialLength: "TODO: public trial statement (none is offered; organisations use Free)",
    paymentMethods: "TODO: payment methods enabled in Stripe",
    hostingProvider: "TODO: infrastructure / hosting provider",
    backupPractice: "TODO: backup and restore practice",
    incidentProcess: "TODO: incident response process and any response-time commitment",
    subprocessors: "TODO: list of subprocessors",
    retentionSchedule: "TODO: retention schedule beyond the plan limits shown in the product",
    sla: "TODO: service level commitment, if any is offered",
  },
} as const;

export type SiteEmail = keyof typeof SITE.emails;

export function isPlaceholder(value: string): boolean {
  return value.trim().toLowerCase().startsWith("todo");
}

export function policyUpdatedLabel(iso: string = SITE.policiesUpdated): string {
  const [year, month, day] = iso.split("-").map(Number);
  if (!year || !month || !day) return iso;
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, month - 1, day)));
}

export const FOOTER_COLUMNS = [
  {
    title: "Product",
    links: [
      { label: "Features", href: "/#platform" },
      { label: "Pricing", href: "/pricing" },
      { label: "Integrations", href: "/support#integrations" },
    ],
  },
  {
    title: "Company",
    links: [
      { label: "About", href: "/about" },
      { label: "Contact", href: "/contact" },
      { label: "Careers", href: "/careers" },
    ],
  },
  {
    title: "Resources",
    links: [
      { label: "Documentation", href: "/docs" },
      { label: "Help Center", href: "/support" },
      { label: "FAQ", href: "/support#faq" },
      { label: "Status", href: "/status" },
    ],
  },
  {
    title: "Legal",
    links: [
      { label: "Privacy", href: "/privacy" },
      { label: "Terms", href: "/terms" },
      { label: "Cookies", href: "/cookies" },
      { label: "Security", href: "/security" },
    ],
  },
] as const;

/** Routes that must stay reachable without a session. */
export const PUBLIC_INFO_PATHS = [
  "/privacy",
  "/terms",
  "/cookies",
  "/security",
  "/support",
  "/contact",
  "/sales",
  "/billing",
  "/status",
  "/about",
  "/careers",
  "/docs",
] as const;
