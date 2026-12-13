import { afterEach, describe, expect, it, vi } from "vitest";

import { checkoutRequest } from "@/lib/billing/plan-intent";

const fetchMock = vi.fn();

vi.stubGlobal("fetch", fetchMock);

const { startCheckout } = await import("./billing.api");

describe("startCheckout", () => {
  afterEach(() => {
    fetchMock.mockReset();
  });

  it("posts monthly interval and console return URLs, never year", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ data: { url: "https://checkout.stripe.com/c/pay/cs_test_1" } }),
    });

    await startCheckout(checkoutRequest("growth", "https://console.test"));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as Record<string, string>;
    expect(body).toEqual({
      plan: "growth",
      interval: "month",
      successUrl: "https://console.test/settings/billing/success",
      cancelUrl: "https://console.test/settings/billing/canceled",
    });
    expect(JSON.stringify(body)).not.toContain("year");
  });
});
