import { createHmac } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

import { AppConfigService } from "../../config/config.service";
import { AppError } from "../../common/errors/app-error";
import { StripeBillingProvider, verifyStripeSignature } from "./stripe.provider";

describe("verifyStripeSignature", () => {
  const secret = "whsec_test_secret";
  const body = Buffer.from('{"id":"evt_1","type":"invoice.paid"}');
  const now = 1_700_000_000_000;

  it("accepts a matching v1 signature", () => {
    const t = Math.floor(now / 1000);
    const v1 = createHmac("sha256", secret).update(`${t}.${body.toString("utf8")}`).digest("hex");
    expect(() => verifyStripeSignature(body, `t=${t},v1=${v1}`, secret, 300, now)).not.toThrow();
  });

  it("rejects a tampered signature", () => {
    const t = Math.floor(now / 1000);
    expect(() => verifyStripeSignature(body, `t=${t},v1=${"ab".repeat(32)}`, secret, 300, now)).toThrow(AppError);
  });
});

describe("BILLING_AUTOMATIC_TAX", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const checkoutInput = {
    organizationId: "org_1",
    organizationName: "Acme",
    email: "owner@example.test",
    plan: "starter" as const,
    interval: "month" as const,
    trialDays: null,
    successUrl: "https://console.test/ok",
    cancelUrl: "https://console.test/cancel",
    customerId: "cus_1",
  };

  it("omits automatic_tax on Checkout and subscription updates when the flag is false", async () => {
    const fetchMock = mockStripeFetch();
    vi.stubGlobal("fetch", fetchMock);
    const provider = new StripeBillingProvider(billingConfig("false"));

    await provider.createCheckoutSession(checkoutInput);
    await provider.updateSubscriptionPlan("sub_1", "growth", "month");

    const checkoutBody = formBody(fetchMock, "/checkout/sessions");
    expect(checkoutBody.get("automatic_tax[enabled]")).toBeNull();
    expect(checkoutBody.get("tax_id_collection[enabled]")).toBe("true");
    expect(checkoutBody.get("billing_address_collection")).toBe("required");

    const updateBody = formBody(fetchMock, "/subscriptions/sub_1", "POST");
    expect(updateBody.get("automatic_tax[enabled]")).toBeNull();
  });

  it("sends automatic_tax[enabled]=true when the flag is true", async () => {
    const fetchMock = mockStripeFetch();
    vi.stubGlobal("fetch", fetchMock);
    const provider = new StripeBillingProvider(billingConfig("true"));

    await provider.createCheckoutSession(checkoutInput);
    await provider.updateSubscriptionPlan("sub_1", "growth", "month");

    expect(formBody(fetchMock, "/checkout/sessions").get("automatic_tax[enabled]")).toBe("true");
    expect(formBody(fetchMock, "/subscriptions/sub_1", "POST").get("automatic_tax[enabled]")).toBe("true");
  });
});

function billingConfig(automaticTax: "true" | "false"): AppConfigService {
  return new AppConfigService({
    NODE_ENV: "test",
    PERSISTENCE_DRIVER: "memory",
    STREAM_DRIVER: "memory",
    STRIPE_SECRET_KEY: "sk_test_fake",
    STRIPE_PRICE_STARTER_MONTH: "price_starter",
    STRIPE_PRICE_GROWTH_MONTH: "price_growth",
    BILLING_AUTOMATIC_TAX: automaticTax,
  });
}

function mockStripeFetch() {
  return vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const path = String(url);
    if (path.endsWith("/checkout/sessions")) {
      return jsonResponse({ id: "cs_1", url: "https://checkout.test/cs_1" });
    }
    if (path.includes("/subscriptions/sub_1") && (init?.method ?? "GET") === "GET") {
      return jsonResponse({ items: { data: [{ id: "si_1" }] } });
    }
    if (path.includes("/subscriptions/sub_1")) {
      return jsonResponse({ id: "sub_1" });
    }
    throw new Error(`unexpected Stripe call ${init?.method ?? "GET"} ${path}`);
  });
}

function jsonResponse(body: unknown) {
  return {
    ok: true,
    json: async () => body,
  } as Response;
}

function formBody(
  fetchMock: ReturnType<typeof vi.fn>,
  pathSuffix: string,
  method = "POST",
): URLSearchParams {
  const call = fetchMock.mock.calls.find((entry) => {
    const url = String(entry[0]);
    const init = entry[1] as RequestInit | undefined;
    return url.endsWith(pathSuffix) && (init?.method ?? "GET") === method;
  });
  if (!call) throw new Error(`no ${method} ${pathSuffix} call`);
  return new URLSearchParams(String((call[1] as RequestInit).body ?? ""));
}
