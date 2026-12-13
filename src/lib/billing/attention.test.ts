import { describe, expect, it } from "vitest";

import { billingAttention } from "./attention";

describe("billingAttention", () => {
  it("surfaces past_due even when write access is still open", () => {
    const notice = billingAttention("past_due", true);
    expect(notice?.kind).toBe("past_due");
    expect(notice?.action).toBe("portal");
    expect(notice?.body).toMatch(/payment method/i);
  });

  it("says writes are blocked when unpaid and writeAccess is false", () => {
    const notice = billingAttention("unpaid", false);
    expect(notice?.kind).toBe("unpaid");
    expect(notice?.body).toMatch(/writes are blocked/i);
  });

  it("points incomplete checkout back to billing, not the portal", () => {
    expect(billingAttention("incomplete", false)?.action).toBe("billing");
    expect(billingAttention("incomplete_expired", false)?.kind).toBe("incomplete");
  });

  it("does not advertise a trial when Stripe reports trialing", () => {
    expect(billingAttention("trialing", true)).toBeNull();
    expect(billingAttention("active", true)).toBeNull();
    expect(billingAttention("canceled", false)).toBeNull();
  });
});
