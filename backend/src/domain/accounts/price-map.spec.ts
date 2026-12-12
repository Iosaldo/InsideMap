import { describe, expect, it } from "vitest";

import {
  LIVE_MONTHLY_PRICE_IDS,
  lookupKeyFor,
  planIntervalFromLookupKey,
  planIntervalFromPrice,
} from "./price-map";

describe("lookupKeyFor", () => {
  it("names monthly and yearly keys without creating yearly prices", () => {
    expect(lookupKeyFor("starter", "month")).toBe("starter_month");
    expect(lookupKeyFor("growth", "year")).toBe("growth_year");
  });
});

describe("planIntervalFromLookupKey", () => {
  it("parses the six catalogue keys", () => {
    expect(planIntervalFromLookupKey("business_month")).toEqual({
      plan: "business",
      interval: "month",
    });
    expect(planIntervalFromLookupKey("starter_year")).toEqual({
      plan: "starter",
      interval: "year",
    });
  });

  it("rejects unknown keys", () => {
    expect(planIntervalFromLookupKey("enterprise_month")).toBeNull();
    expect(planIntervalFromLookupKey(null)).toBeNull();
  });
});

describe("planIntervalFromPrice", () => {
  it("prefers lookup_key over a stale price id so a Customer Portal change wins", () => {
    expect(
      planIntervalFromPrice({
        priceId: LIVE_MONTHLY_PRICE_IDS.starter_month,
        lookupKey: "growth_month",
        readEnv: () => LIVE_MONTHLY_PRICE_IDS.starter_month,
      }),
    ).toEqual({ plan: "growth", interval: "month" });
  });

  it("falls back to STRIPE_PRICE_* env when the Price has no lookup_key", () => {
    expect(
      planIntervalFromPrice({
        priceId: "price_env_growth",
        lookupKey: null,
        readEnv: (key) => (key === "STRIPE_PRICE_GROWTH_MONTH" ? "price_env_growth" : undefined),
      }),
    ).toEqual({ plan: "growth", interval: "month" });
  });

  it("maps known live monthly ids without env", () => {
    expect(
      planIntervalFromPrice({
        priceId: LIVE_MONTHLY_PRICE_IDS.business_month,
        lookupKey: null,
      }),
    ).toEqual({ plan: "business", interval: "month" });
  });

  it("returns null when nothing matches", () => {
    expect(planIntervalFromPrice({ priceId: "price_unknown", lookupKey: null })).toBeNull();
  });
});
