import type { PaidPlan } from "./account";
import { PAID_PLANS } from "./account";

/**
 * Stripe Price lookup_keys. Monthly keys are what we create today.
 * Yearly keys stay in the map so annual prices can be added later without
 * renaming; checkout currently rejects `interval=year`.
 */
export const PRICE_LOOKUP_KEYS = [
  "starter_month",
  "starter_year",
  "growth_month",
  "growth_year",
  "business_month",
  "business_year",
] as const;

export type PriceLookupKey = (typeof PRICE_LOOKUP_KEYS)[number];

export const ENV_PRICE_KEYS = {
  starter: { month: "STRIPE_PRICE_STARTER_MONTH", year: "STRIPE_PRICE_STARTER_YEAR" },
  growth: { month: "STRIPE_PRICE_GROWTH_MONTH", year: "STRIPE_PRICE_GROWTH_YEAR" },
  business: { month: "STRIPE_PRICE_BUSINESS_MONTH", year: "STRIPE_PRICE_BUSINESS_YEAR" },
} as const;

/** Live-mode monthly prices. Map only — never PATCH these objects. */
export const LIVE_MONTHLY_PRICE_IDS = {
  starter_month: "price_1UJI4UB1z2uwVaD9VowAeplX",
  growth_month: "price_1UJXLDB1z2uwVaD9anNDroTh",
  business_month: "price_1UJXdRB1z2uwVaD97zd4BCGa",
} as const;

export function lookupKeyFor(plan: PaidPlan, interval: "month" | "year"): PriceLookupKey {
  return `${plan}_${interval}`;
}

export function planIntervalFromLookupKey(
  key: string | null | undefined,
): { plan: PaidPlan; interval: "month" | "year" } | null {
  if (!key) return null;
  const match = /^(starter|growth|business)_(month|year)$/.exec(key);
  if (!match) return null;
  return { plan: match[1] as PaidPlan, interval: match[2] as "month" | "year" };
}

export type EnvPriceReader = (key: string) => string | undefined;

/**
 * Resolves plan + interval from a Stripe Price on a subscription item.
 *
 * Lookup_key wins (Customer Portal changes the price, not our checkout
 * metadata). Env `STRIPE_PRICE_*` ids are the fallback when the Price has no
 * lookup_key (legacy live monthly prices).
 */
export function planIntervalFromPrice(input: {
  priceId?: string | null;
  lookupKey?: string | null;
  readEnv?: EnvPriceReader;
}): { plan: PaidPlan; interval: "month" | "year" } | null {
  const fromKey = planIntervalFromLookupKey(input.lookupKey);
  if (fromKey) return fromKey;

  const priceId = input.priceId;
  if (!priceId) return null;

  const readEnv = input.readEnv;
  if (readEnv) {
    for (const plan of PAID_PLANS) {
      for (const interval of ["month", "year"] as const) {
        const envId = readEnv(ENV_PRICE_KEYS[plan][interval]);
        if (envId && envId === priceId) return { plan, interval };
      }
    }
  }

  for (const [key, id] of Object.entries(LIVE_MONTHLY_PRICE_IDS)) {
    if (id === priceId) return planIntervalFromLookupKey(key);
  }

  return null;
}

export function envPriceId(
  readEnv: EnvPriceReader,
  plan: PaidPlan,
  interval: "month" | "year",
): string | undefined {
  return readEnv(ENV_PRICE_KEYS[plan][interval]) || undefined;
}
