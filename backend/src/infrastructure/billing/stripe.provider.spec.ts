import { createHmac } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

import { AppConfigService } from "../../config/config.service";
import { AppError } from "../../common/errors/app-error";
import { BillingCustomerNotFoundError } from "../../ports";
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
    expect(checkoutBody.get("managed_payments[enabled]")).toBe("false");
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

describe("StripeBillingProvider", () => {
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

  it("sends locale, tax id, address collection and the Checkout Stripe-Version", async () => {
    const fetchMock = mockStripeFetch();
    vi.stubGlobal("fetch", fetchMock);
    const provider = new StripeBillingProvider(billingConfig("false"));
    await provider.createCheckoutSession(checkoutInput);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.stripe.com/v1/checkout/sessions");
    expect((init.headers as Record<string, string>)["Stripe-Version"]).toBe("2025-03-31.basil");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer sk_test_fake");
    const body = formBody(fetchMock, "/checkout/sessions");
    expect(body.get("locale")).toBe("pt");
    expect(body.get("customer")).toBe("cus_1");
    expect(body.get("allow_promotion_codes")).toBe("true");
    expect(body.get("customer_update[address]")).toBe("auto");
    expect(body.get("customer_update[name]")).toBe("auto");
    expect(body.get("subscription_data[trial_period_days]")).toBeNull();
  });

  it("reuses an existing customer id after confirming it in Stripe", async () => {
    const fetchMock = mockStripeFetch({
      "GET /customers/cus_existing": { id: "cus_existing" },
    });
    vi.stubGlobal("fetch", fetchMock);
    const provider = new StripeBillingProvider(billingConfig("false"));
    await expect(
      provider.ensureCustomer({
        organizationId: "org_1",
        email: "owner@example.test",
        name: "Acme",
        existingCustomerId: "cus_existing",
      }),
    ).resolves.toBe("cus_existing");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/customers/cus_existing");
  });

  it("creates a replacement customer when the stored id is missing in this Stripe mode", async () => {
    const fetchMock = mockStripeFetch({
      "GET /customers/cus_stale": stripeMissingCustomer("cus_stale", "id"),
      "/customers/search": { data: [] },
      "GET /customers?": { data: [] },
      "POST /customers": { id: "cus_live" },
    });
    vi.stubGlobal("fetch", fetchMock);
    const provider = new StripeBillingProvider(billingConfig("false"));
    await expect(
      provider.ensureCustomer({
        organizationId: "org_1",
        email: "owner@example.test",
        name: "Acme",
        existingCustomerId: "cus_stale",
      }),
    ).resolves.toBe("cus_live");
    expect(formBody(fetchMock, "/customers").get("metadata[organizationId]")).toBe("org_1");
    const customerPosts = fetchMock.mock.calls.filter((entry) => {
      const url = String(entry[0]);
      const method = (entry[1] as RequestInit | undefined)?.method ?? "GET";
      return method === "POST" && url.endsWith("/customers");
    });
    expect(customerPosts).toHaveLength(1);
  });

  it("treats a deleted Stripe customer as missing and creates a replacement once", async () => {
    const fetchMock = mockStripeFetch({
      "GET /customers/cus_deleted": { id: "cus_deleted", deleted: true },
      "/customers/search": { data: [] },
      "GET /customers?": { data: [] },
      "POST /customers": { id: "cus_live" },
    });
    vi.stubGlobal("fetch", fetchMock);
    const provider = new StripeBillingProvider(billingConfig("false"));
    await expect(
      provider.ensureCustomer({
        organizationId: "org_1",
        email: "owner@example.test",
        name: "Acme",
        existingCustomerId: "cus_deleted",
      }),
    ).resolves.toBe("cus_live");
    const customerPosts = fetchMock.mock.calls.filter((entry) => {
      const url = String(entry[0]);
      const method = (entry[1] as RequestInit | undefined)?.method ?? "GET";
      return method === "POST" && url.endsWith("/customers");
    });
    expect(customerPosts).toHaveLength(1);
  });

  it("creates a customer when search and email lookup miss", async () => {
    const fetchMock = mockStripeFetch({
      "/customers/search": { data: [] },
      "GET /customers?": { data: [] },
      "POST /customers": { id: "cus_new" },
    });
    vi.stubGlobal("fetch", fetchMock);
    const provider = new StripeBillingProvider(billingConfig("false"));
    await expect(
      provider.ensureCustomer({
        organizationId: "org_1",
        email: "owner@example.test",
        name: "Acme",
        existingCustomerId: null,
      }),
    ).resolves.toBe("cus_new");
    const created = formBody(fetchMock, "/customers");
    expect(created.get("metadata[organizationId]")).toBe("org_1");
    expect(created.get("preferred_locales[0]")).toBe("pt");
  });

  it("resolves a monthly price by lookup_key when STRIPE_PRICE_* is unset", async () => {
    const fetchMock = mockStripeFetch({
      "/prices?": { data: [{ id: "price_from_lookup" }] },
    });
    vi.stubGlobal("fetch", fetchMock);
    const provider = new StripeBillingProvider(
      new AppConfigService({
        NODE_ENV: "test",
        PERSISTENCE_DRIVER: "memory",
        STREAM_DRIVER: "memory",
        STRIPE_SECRET_KEY: "sk_test_fake",
      }),
    );
    await provider.createCheckoutSession(checkoutInput);
    const priceCall = fetchMock.mock.calls.find((entry) => String(entry[0]).includes("/prices?"));
    expect(String(priceCall?.[0])).toContain("lookup_keys");
    expect(formBody(fetchMock, "/checkout/sessions").get("line_items[0][price]")).toBe("price_from_lookup");
  });

  it("rejects annual billing when the YEAR price env is empty", async () => {
    vi.stubGlobal("fetch", mockStripeFetch());
    const provider = new StripeBillingProvider(billingConfig("false"));
    await expect(provider.createCheckoutSession({ ...checkoutInput, interval: "year" })).rejects.toMatchObject({
      code: "validation_failed",
    });
  });

  it("lists invoices and maps unix timestamps to ms", async () => {
    const fetchMock = mockStripeFetch({
      "/invoices?": {
        data: [
          {
            id: "in_1",
            amount_paid: 1900,
            currency: "eur",
            status: "paid",
            created: 1_700_000_000,
            hosted_invoice_url: "https://invoice.test/in_1",
            period_start: 1_700_000_000,
            period_end: 1_702_592_000,
          },
        ],
      },
    });
    vi.stubGlobal("fetch", fetchMock);
    const provider = new StripeBillingProvider(billingConfig("false"));
    await expect(provider.listInvoices("cus_1")).resolves.toEqual([
      {
        id: "in_1",
        amountPaidCents: 1900,
        currency: "eur",
        status: "paid",
        createdAt: 1_700_000_000_000,
        hostedInvoiceUrl: "https://invoice.test/in_1",
        periodStart: 1_700_000_000_000,
        periodEnd: 1_702_592_000_000,
      },
    ]);
  });

  it("maps resource_missing No such customer even when param is retrieve id", async () => {
    const fetchMock = mockStripeFetch({
      "/invoices?": stripeMissingCustomer("cus_gone", "id"),
    });
    vi.stubGlobal("fetch", fetchMock);
    const provider = new StripeBillingProvider(billingConfig("false"));
    await expect(provider.listInvoices("cus_gone")).rejects.toBeInstanceOf(BillingCustomerNotFoundError);
  });

  it("maps resource_missing on a customer to BillingCustomerNotFoundError", async () => {
    const missing = stripeMissingCustomer("cus_gone", "customer");
    const fetchMock = mockStripeFetch({
      "/invoices?": missing,
      "/checkout/sessions": missing,
      "/billing_portal/sessions": missing,
    });
    vi.stubGlobal("fetch", fetchMock);
    const provider = new StripeBillingProvider(billingConfig("false"));

    await expect(provider.listInvoices("cus_gone")).rejects.toBeInstanceOf(BillingCustomerNotFoundError);
    await expect(provider.createCheckoutSession(checkoutInput)).rejects.toBeInstanceOf(
      BillingCustomerNotFoundError,
    );
    await expect(
      provider.createPortalSession({ customerId: "cus_gone", returnUrl: "https://console.test/billing" }),
    ).rejects.toBeInstanceOf(BillingCustomerNotFoundError);
  });

  it("leaves other Stripe errors as dependency_unavailable", async () => {
    const fetchMock = mockStripeFetch({
      "/invoices?": {
        $error: true,
        error: { code: "api_error", message: "Stripe is down" },
      },
      "/checkout/sessions": {
        $error: true,
        error: { code: "resource_missing", param: "line_items[0][price]", message: "No such price: 'price_x'" },
      },
    });
    vi.stubGlobal("fetch", fetchMock);
    const provider = new StripeBillingProvider(billingConfig("false"));

    await expect(provider.listInvoices("cus_1")).rejects.toMatchObject({
      code: "dependency_unavailable",
      detail: "Stripe is down",
    });
    await expect(provider.createCheckoutSession(checkoutInput)).rejects.toMatchObject({
      code: "dependency_unavailable",
      detail: "No such price: 'price_x'",
    });
  });

  it("parses a signed webhook including event.created", () => {
    const secret = "whsec_test_secret";
    const raw = Buffer.from(
      JSON.stringify({
        id: "evt_9",
        type: "invoice.paid",
        created: 1_700_000_111,
        data: { object: { id: "in_9" } },
      }),
    );
    const t = Math.floor(Date.now() / 1000);
    const v1 = createHmac("sha256", secret).update(`${t}.${raw.toString("utf8")}`).digest("hex");
    const provider = new StripeBillingProvider(
      new AppConfigService({
        NODE_ENV: "test",
        PERSISTENCE_DRIVER: "memory",
        STREAM_DRIVER: "memory",
        STRIPE_SECRET_KEY: "sk_test_fake",
        STRIPE_WEBHOOK_SECRET: secret,
      }),
    );
    const event = provider.parseWebhook(raw, `t=${t},v1=${v1}`);
    expect(event).toEqual({
      id: "evt_9",
      type: "invoice.paid",
      created: 1_700_000_111,
      data: { id: "in_9" },
    });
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

function mockStripeFetch(extra: Record<string, unknown> = {}) {
  return vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const path = String(url);
    const method = init?.method ?? "GET";
    for (const [key, body] of Object.entries(extra)) {
      const [maybeMethod, rest] = key.includes(" ") ? key.split(" ", 2) : [null, key];
      const matchMethod = maybeMethod ?? "GET";
      const matchPath = rest ?? key;
      if (maybeMethod && method === matchMethod && path.includes(matchPath!)) {
        return jsonResponse(body);
      }
      if (!maybeMethod && path.includes(key)) return jsonResponse(body);
    }
    if (path.endsWith("/checkout/sessions")) {
      return jsonResponse({ id: "cs_1", url: "https://checkout.test/cs_1" });
    }
    if (path.endsWith("/billing_portal/sessions")) {
      return jsonResponse({ url: "https://billing.test/portal" });
    }
    if (path.includes("/subscriptions/sub_1") && method === "GET") {
      return jsonResponse({ items: { data: [{ id: "si_1" }] } });
    }
    if (path.includes("/subscriptions/sub_1")) {
      return jsonResponse({ id: "sub_1" });
    }
    if (path.endsWith("/customers") && method === "POST") {
      return jsonResponse({ id: "cus_new" });
    }
    if (method === "GET" && /\/customers\/cus_[^/?]+$/.test(path)) {
      const id = path.slice(path.lastIndexOf("/") + 1);
      return jsonResponse({ id });
    }
    throw new Error(`unexpected Stripe call ${method} ${path}`);
  });
}

function stripeMissingCustomer(customerId: string, param: "customer" | "id") {
  return {
    $error: true,
    error: {
      code: "resource_missing",
      param,
      message: `No such customer: '${customerId}'`,
    },
  };
}

function jsonResponse(body: unknown) {
  if (isStripeErrorBody(body)) {
    return {
      ok: false,
      json: async () => ({ error: body.error }),
    } as Response;
  }
  return {
    ok: true,
    json: async () => body,
  } as Response;
}

function isStripeErrorBody(body: unknown): body is { $error: true; error: unknown } {
  return Boolean(body && typeof body === "object" && "$error" in body);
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
