import { describe, expect, it } from "vitest";

import { PLAN_CATALOGUE, PRICE_TAX_NOTE, planById, planCtaHref } from "./plans";

describe("plan catalogue", () => {
  it("highlights Growth as recommended", () => {
    expect(PLAN_CATALOGUE.find((plan) => plan.highlighted)?.id).toBe("growth");
  });

  it("maps legacy ids onto the current catalogue", () => {
    expect(planById("trial").id).toBe("free");
    expect(planById("business").id).toBe("business");
  });

  it("publishes monthly prices and no annual figures", () => {
    expect(PLAN_CATALOGUE.map((plan) => [plan.id, plan.monthlyLabel, plan.yearlyLabel])).toEqual([
      ["free", "€0", null],
      ["starter", "€19", null],
      ["growth", "€49", null],
      ["business", "€149", null],
      ["enterprise", "From €500", null],
    ]);
  });

  it("carries the paid plan on signup CTAs", () => {
    expect(planCtaHref("free")).toBe("/signup");
    expect(planCtaHref("starter")).toBe("/signup?plan=starter");
    expect(planCtaHref("growth")).toBe("/signup?plan=growth");
    expect(planCtaHref("business")).toBe("/signup?plan=business");
  });

  it("states that listed prices exclude applicable taxes, without promising Stripe Tax", () => {
    expect(PRICE_TAX_NOTE).toMatch(/exclude applicable taxes/i);
    expect(PRICE_TAX_NOTE).toMatch(/Impostos aplicáveis podem ser adicionados no checkout/);
    expect(PRICE_TAX_NOTE).not.toMatch(/23%/);
    expect(PRICE_TAX_NOTE).not.toMatch(/Stripe Tax/i);
    expect(PRICE_TAX_NOTE).not.toMatch(/IVA is calculated/i);
  });
});
