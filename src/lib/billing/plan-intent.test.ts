import { describe, expect, it } from "vitest";

import { planCtaHref } from "@/lib/plans";

import {
  CHECKOUT_CANCELED_PATH,
  CHECKOUT_SUCCESS_PATH,
  checkoutRequest,
  isPaidSelfServePlan,
  loginWithPlanNext,
  parsePaidPlan,
  planBillingPath,
  planOnboardingPath,
} from "./plan-intent";

describe("parsePaidPlan", () => {
  it("accepts the self-serve paid SKUs", () => {
    expect(parsePaidPlan("starter")).toBe("starter");
    expect(parsePaidPlan("Growth")).toBe("growth");
    expect(parsePaidPlan(" business ")).toBe("business");
  });

  it("drops free, enterprise, interval leftovers and junk", () => {
    expect(parsePaidPlan("free")).toBeNull();
    expect(parsePaidPlan("enterprise")).toBeNull();
    expect(parsePaidPlan("year")).toBeNull();
    expect(parsePaidPlan("starter_year")).toBeNull();
    expect(parsePaidPlan(null)).toBeNull();
    expect(parsePaidPlan(undefined)).toBeNull();
    expect(isPaidSelfServePlan("trial")).toBe(false);
  });
});

describe("plan intent hrefs", () => {
  it("puts ?plan= on public CTAs, onboarding and billing", () => {
    expect(planCtaHref("starter")).toBe("/signup?plan=starter");
    expect(planCtaHref("free")).toBe("/signup");
    expect(planOnboardingPath("growth")).toBe("/onboarding/organization?plan=growth");
    expect(planBillingPath("business")).toBe("/settings/billing?plan=business");
    expect(loginWithPlanNext("growth")).toBe(
      "/login?next=%2Fonboarding%2Forganization%3Fplan%3Dgrowth",
    );
  });
});

describe("checkoutRequest", () => {
  it("always sends monthly interval and console return URLs", () => {
    expect(checkoutRequest("growth", "https://console.example/")).toEqual({
      plan: "growth",
      interval: "month",
      successUrl: `https://console.example${CHECKOUT_SUCCESS_PATH}`,
      cancelUrl: `https://console.example${CHECKOUT_CANCELED_PATH}`,
    });
  });
});
