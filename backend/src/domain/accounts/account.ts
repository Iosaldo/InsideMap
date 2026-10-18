/**
 * Accounts — the tenant boundary itself.
 *
 * An organization is not one aggregate among many: it is the scope every other
 * row in the system hangs off. That makes its identity fields worth more care
 * than their size suggests. The slug in particular is a public namespace — it
 * appears in URLs and is unique across all tenants — so it is derived and
 * validated by pure functions here, where it can be tested exhaustively,
 * rather than inside a request handler.
 */

export type Plan = "free" | "starter" | "growth" | "business" | "enterprise";
export type PaidPlan = "starter" | "growth" | "business";

export const PLANS = ["free", "starter", "growth", "business", "enterprise"] as const satisfies readonly Plan[];
export const PAID_PLANS = ["starter", "growth", "business"] as const satisfies readonly PaidPlan[];

export type SubscriptionStatus =
  | "trialing"
  | "active"
  | "past_due"
  | "canceled"
  | "incomplete"
  | "incomplete_expired"
  | "unpaid";

export const SUBSCRIPTION_STATUSES = [
  "trialing",
  "active",
  "past_due",
  "canceled",
  "incomplete",
  "incomplete_expired",
  "unpaid",
] as const satisfies readonly SubscriptionStatus[];

export type BillingProvider = "none" | "stripe" | "contract";
export type BillingInterval = "month" | "year";

/**
 * Statuses that keep the subscribed plan's write entitlements.
 *
 * Everything else falls back to Free limits. Existing rows are never deleted.
 */
export const WRITE_ACCESS_STATUSES: ReadonlySet<SubscriptionStatus> = new Set([
  "trialing",
  "active",
  "past_due",
]);

export interface Organization {
  id: string;
  name: string;
  /** Unique across all tenants; appears in URLs. */
  slug: string;
  plan: Plan;
  region: string;
  /** Epoch milliseconds, matching every other timestamp in the domain. */
  createdAt: number;
}

export const SLUG_MIN_LENGTH = 3;
export const SLUG_MAX_LENGTH = 40;

/**
 * Lower-case alphanumerics in hyphen-separated groups.
 *
 * No leading, trailing or doubled hyphen, which keeps a slug unambiguous when
 * it is concatenated into a hostname or a path segment.
 */
export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Slugs the platform keeps for itself.
 *
 * These would otherwise collide with existing or obviously-coming routes and
 * subdomains. Refusing them at creation is cheap; renaming a tenant that
 * already owns `api` is not.
 */
const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  "admin",
  "api",
  "app",
  "assets",
  "auth",
  "billing",
  "console",
  "dashboard",
  "docs",
  "events",
  "health",
  "insightos",
  "internal",
  "login",
  "mail",
  "public",
  "root",
  "signals",
  "static",
  "status",
  "support",
  "system",
  "webhooks",
  "www",
]);

/**
 * Derives a slug from a display name.
 *
 * Diacritics are folded rather than dropped, so "Böhm Logístics" becomes
 * `bohm-logistics` and not `bhm-logstics`. Scripts with no Latin form — Kanji,
 * Cyrillic, Arabic — fold to nothing, and this returns an empty string rather
 * than inventing an identifier: the caller is expected to ask for an explicit
 * slug instead. Silently naming a tenant `org-1` would be worse than refusing.
 */
export function slugify(name: string): string {
  const folded = name
    .normalize("NFKD")
    // Combining marks left behind by the decomposition above.
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-");

  // Truncation happens before the final trim so that cutting mid-word cannot
  // leave a trailing hyphen behind.
  return folded.slice(0, SLUG_MAX_LENGTH).replace(/^-+|-+$/g, "");
}

export function isReservedSlug(slug: string): boolean {
  return RESERVED_SLUGS.has(slug);
}

/** Why a slug was rejected, or null when it is acceptable. */
export type SlugRejection = "too_short" | "too_long" | "malformed" | "reserved";

export function rejectSlug(slug: string): SlugRejection | null {
  if (slug.length < SLUG_MIN_LENGTH) return "too_short";
  if (slug.length > SLUG_MAX_LENGTH) return "too_long";
  if (!SLUG_PATTERN.test(slug)) return "malformed";
  if (isReservedSlug(slug)) return "reserved";
  return null;
}
