import { describe, expect, it } from "vitest";

import { PLANS } from "../../domain/accounts/account";
import { applyOverrides, limitsFor, PLAN_LIMITS, PLAN_PRICES } from "./plan-limits";

describe("limitsFor", () => {
  it("returns the map entry for a known plan", () => {
    expect(limitsFor("enterprise").sso).toBe(true);
    expect(limitsFor("free").members).toBe(2);
    expect(limitsFor("growth").eventsPerMinute).toBe(PLAN_LIMITS.growth.eventsPerMinute);
  });

  it("treats an unknown plan as free rather than inventing enterprise", () => {
    expect(limitsFor("gold")).toEqual(PLAN_LIMITS.free);
  });

  it("publishes the commercial price list in euro cents", () => {
    expect(PLAN_PRICES).toEqual({
      free: { monthlyCents: 0, yearlyCents: 0 },
      starter: { monthlyCents: 1_900, yearlyCents: 19_000 },
      growth: { monthlyCents: 4_900, yearlyCents: 49_000 },
      business: { monthlyCents: 14_900, yearlyCents: 149_000 },
      enterprise: { monthlyCents: 50_000, yearlyCents: null },
    });
  });

  it("publishes a finite audit retention on every plan", () => {
    for (const plan of PLANS) {
      expect(PLAN_LIMITS[plan].auditRetentionDays).toBeGreaterThan(0);
    }
  });
});

describe("applyOverrides", () => {
  it("lets an enterprise contract raise a single key without replacing the catalogue", () => {
    const next = applyOverrides(PLAN_LIMITS.growth, [{ key: "MAX_EVENTS_MONTH", numberValue: 5_000_000 }]);
    expect(next.eventsPerMonth).toBe(5_000_000);
    expect(next.members).toBe(PLAN_LIMITS.growth.members);
    expect(next.sso).toBe(false);
  });
});
