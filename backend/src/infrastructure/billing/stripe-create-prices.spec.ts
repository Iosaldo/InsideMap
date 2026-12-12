import { describe, expect, it, vi } from "vitest";

import {
  SKUS,
  TAX_BEHAVIOR,
  TAX_CODE,
  parseArgs,
  syncPrices,
} from "../../../scripts/stripe-create-prices.mjs";

describe("stripe-create-prices", () => {
  it("parses --dry-run", () => {
    expect(parseArgs(["--dry-run"]).dryRun).toBe(true);
    expect(parseArgs([]).dryRun).toBe(false);
  });

  it("creates only monthly lookup_keys with the SaaS tax code", () => {
    expect(SKUS.map((sku: { lookupKey: string }) => sku.lookupKey)).toEqual([
      "starter_month",
      "growth_month",
      "business_month",
    ]);
    expect(TAX_CODE).toBe("txcd_10103000");
    expect(TAX_BEHAVIOR).toBe("exclusive");
  });

  it("dry-run never calls fetch", async () => {
    const fetchImpl = vi.fn();
    const log = { error: vi.fn(), log: vi.fn() };
    const result = await syncPrices({
      secret: "sk_test_never_used",
      dryRun: true,
      fetchImpl,
      log,
    });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(result.dryRun).toBe(true);
    expect(result.actions).toHaveLength(3);
    expect(Object.keys(result.env)).toEqual([
      "STRIPE_PRICE_STARTER_MONTH",
      "STRIPE_PRICE_GROWTH_MONTH",
      "STRIPE_PRICE_BUSINESS_MONTH",
    ]);
  });

  it("is idempotent: a second run reuses prices found by lookup_key", async () => {
    const prices = new Map();
    const products = new Map();
    let seq = 0;
    const fetchImpl = vi.fn(async (url, init) => {
      const path = String(url).replace("https://api.stripe.com/v1", "");
      const method = init?.method ?? "GET";
      if (method === "GET" && path.startsWith("/prices?")) {
        const key = new URL(`https://x${path}`).searchParams.get("lookup_keys[0]");
        const hit = key ? prices.get(key) : null;
        return json({ data: hit ? [hit] : [] });
      }
      if (method === "GET" && path.startsWith("/products?")) {
        return json({ data: [...products.values()] });
      }
      if (method === "POST" && path === "/products") {
        const body = Object.fromEntries(new URLSearchParams(init.body));
        seq += 1;
        const product = { id: `prod_${seq}`, metadata: { plan: body["metadata[plan]"] } };
        products.set(product.id, product);
        return json(product);
      }
      if (method === "POST" && path === "/prices") {
        const body = Object.fromEntries(new URLSearchParams(init.body));
        expect(body.tax_behavior).toBe("exclusive");
        expect(body.lookup_key).toMatch(/_month$/);
        seq += 1;
        const price = {
          id: `price_${seq}`,
          lookup_key: body.lookup_key,
          product: body.product,
        };
        prices.set(body.lookup_key, price);
        return json(price);
      }
      throw new Error(`unexpected ${method} ${path}`);
    });

    const silent = { error: vi.fn(), log: vi.fn() };
    const first = await syncPrices({
      secret: "sk_test_fake",
      dryRun: false,
      fetchImpl,
      log: silent,
    });
    const created = first.actions.filter((row: { created?: string }) => row.created === "price");
    expect(created).toHaveLength(3);

    const second = await syncPrices({
      secret: "sk_test_fake",
      dryRun: false,
      fetchImpl,
      log: silent,
    });
    expect(second.actions.every((row: { reused?: string }) => row.reused === "price")).toBe(true);
    expect(second.env).toEqual(first.env);
    expect(fetchImpl.mock.calls.some((call) => call[1]?.method === "POST" && String(call[0]).endsWith("/prices"))).toBe(
      true,
    );
    const pricePosts = fetchImpl.mock.calls.filter(
      (call) => call[1]?.method === "POST" && String(call[0]).endsWith("/prices"),
    );
    expect(pricePosts).toHaveLength(3);
  });
});

function json(body: unknown) {
  return {
    ok: true,
    json: async () => body,
  };
}
