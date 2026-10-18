import { describe, expect, it } from "vitest";

import { PLAN_CATALOGUE, planById } from "./plans";

describe("plan catalogue", () => {
  it("highlights Growth as recommended", () => {
    expect(PLAN_CATALOGUE.find((plan) => plan.highlighted)?.id).toBe("growth");
  });

  it("maps legacy ids onto the current catalogue", () => {
    expect(planById("trial").id).toBe("free");
    expect(planById("business").id).toBe("business");
  });

  it("publishes the commercial price list", () => {
    expect(PLAN_CATALOGUE.map((plan) => [plan.id, plan.monthlyLabel, plan.yearlyLabel])).toEqual([
      ["free", "€0", "€0"],
      ["starter", "€19", "€190/year"],
      ["growth", "€49", "€490/year"],
      ["business", "€149", "€1,490/year"],
      ["enterprise", "From €500", "Custom"],
    ]);
  });
});
