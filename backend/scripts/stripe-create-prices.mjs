/**
 * Ensures Stripe products + monthly recurring prices for self-serve plans.
 *
 * Monthly only. Annual lookup_keys exist in code for later; this script does
 * not create yearly Prices.
 *
 * Idempotent: existing Prices are found by lookup_key and reused, never
 * PATCHed. Live monthly ids (starter/growth/business) are mapped only.
 *
 * Usage:
 *   node scripts/stripe-create-prices.mjs --dry-run
 *   node scripts/stripe-create-prices.mjs
 *
 * Reads STRIPE_SECRET_KEY from the environment (or backend/.env). Never
 * hardcode keys — https://docs.stripe.com/keys-best-practices
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const STRIPE_API = "https://api.stripe.com/v1";
export const STRIPE_VERSION = "2024-06-20";
export const TAX_CODE = "txcd_10103000";
export const TAX_BEHAVIOR = "exclusive";

/** Keep in lockstep with src/modules/entitlements/plan-limits.ts PLAN_PRICES. */
export const SKUS = [
  {
    id: "starter",
    name: "InsideMap Starter",
    description: "A working team with standard detection, API access and webhooks.",
    monthlyCents: 1_900,
    lookupKey: "starter_month",
  },
  {
    id: "growth",
    name: "InsideMap Growth",
    description: "Advanced detection, RBAC and analytics for a scaled operation.",
    monthlyCents: 4_900,
    lookupKey: "growth_month",
  },
  {
    id: "business",
    name: "InsideMap Business",
    description: "Higher volume and more seats when Growth is no longer enough.",
    monthlyCents: 14_900,
    lookupKey: "business_month",
  },
];

/** Live monthly Prices — map only, never update. */
export const LIVE_MONTHLY_PRICE_IDS = {
  starter_month: "price_1UJI4UB1z2uwVaD9VowAeplX",
  growth_month: "price_1UJXLDB1z2uwVaD9anNDroTh",
  business_month: "price_1UJXdRB1z2uwVaD97zd4BCGa",
};

export function parseArgs(argv) {
  return {
    dryRun: argv.includes("--dry-run"),
  };
}

export async function syncPrices(options) {
  const {
    secret,
    dryRun,
    fetchImpl = fetch,
    log = console,
  } = options;

  const env = {};
  const actions = [];

  for (const sku of SKUS) {
    if (dryRun) {
      actions.push({
        sku: sku.id,
        lookupKey: sku.lookupKey,
        monthlyCents: sku.monthlyCents,
        taxCode: TAX_CODE,
        taxBehavior: TAX_BEHAVIOR,
        would: "ensure monthly price (no Stripe call)",
      });
      env[`STRIPE_PRICE_${sku.id.toUpperCase()}_MONTH`] = `<${sku.lookupKey}>`;
      continue;
    }

    if (!secret) {
      throw new Error("Set STRIPE_SECRET_KEY (sk_test_…) before running without --dry-run.");
    }

    const existingPrice = await findPriceByLookupKey(fetchImpl, secret, sku.lookupKey);
    let productId = existingPrice?.product
      ? typeof existingPrice.product === "string"
        ? existingPrice.product
        : existingPrice.product.id
      : null;

    if (!productId) {
      const existingProduct = await findProductByPlan(fetchImpl, secret, sku.id);
      if (existingProduct) {
        productId = existingProduct.id;
      } else {
        const product = await stripeForm(fetchImpl, secret, "POST", "/products", {
          name: sku.name,
          description: sku.description,
          tax_code: TAX_CODE,
          "metadata[plan]": sku.id,
        });
        productId = product.id;
        actions.push({ sku: sku.id, created: "product", id: productId });
      }
    }

    let price = existingPrice;
    if (!price) {
      price = await stripeForm(fetchImpl, secret, "POST", "/prices", {
        product: productId,
        currency: "eur",
        unit_amount: String(sku.monthlyCents),
        tax_behavior: TAX_BEHAVIOR,
        lookup_key: sku.lookupKey,
        "recurring[interval]": "month",
        "metadata[plan]": sku.id,
        "metadata[interval]": "month",
      });
      actions.push({ sku: sku.id, created: "price", id: price.id, lookupKey: sku.lookupKey });
    } else {
      actions.push({ sku: sku.id, reused: "price", id: price.id, lookupKey: sku.lookupKey });
    }

    env[`STRIPE_PRICE_${sku.id.toUpperCase()}_MONTH`] = price.id;
  }

  const lines = [
    "",
    "# Paste into backend/.env — monthly only. YEAR keys stay unset until annual ships.",
    "# Enterprise stays contract, no Price.",
  ];
  for (const [key, value] of Object.entries(env)) {
    lines.push(`${key}=${value}`);
  }

  if (typeof log.error === "function") {
    for (const action of actions) {
      log.error(formatAction(action));
    }
  }
  if (typeof log.log === "function") {
    log.log(lines.join("\n"));
  }

  return { env, actions, dryRun: Boolean(dryRun) };
}

function formatAction(action) {
  if (action.would) return `[dry-run] ${action.lookupKey}: ${action.would}`;
  if (action.created) return `Created ${action.created} ${action.id} (${action.sku})`;
  return `Reused ${action.reused} ${action.id} (${action.lookupKey})`;
}

async function findPriceByLookupKey(fetchImpl, secret, lookupKey) {
  const payload = await stripeForm(
    fetchImpl,
    secret,
    "GET",
    `/prices?lookup_keys[0]=${encodeURIComponent(lookupKey)}&active=true`,
    {},
  );
  return payload.data?.[0] ?? null;
}

async function findProductByPlan(fetchImpl, secret, plan) {
  const payload = await stripeForm(fetchImpl, secret, "GET", "/products?limit=100&active=true", {});
  const rows = payload.data ?? [];
  return rows.find((row) => row.metadata?.plan === plan) ?? null;
}

export async function stripeForm(fetchImpl, secret, method, path, fields) {
  const url = `${STRIPE_API}${path}`;
  const init = {
    method,
    headers: {
      Authorization: `Bearer ${secret}`,
      "Stripe-Version": STRIPE_VERSION,
    },
  };
  if (method !== "GET") {
    init.headers["Content-Type"] = "application/x-www-form-urlencoded";
    init.body = new URLSearchParams(fields).toString();
  }
  const response = await fetchImpl(url, init);
  const body = await response.json();
  if (!response.ok) {
    throw new Error(body.error?.message ?? `Stripe ${path} failed (${response.status})`);
  }
  return body;
}

export function loadDotEnv(file) {
  let raw;
  try {
    raw = readFileSync(file, "utf8");
  } catch {
    return;
  }
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] == null) process.env[key] = value;
  }
}

export async function main(argv = process.argv.slice(2), env = process.env, fetchImpl = fetch) {
  loadDotEnv(resolve(import.meta.dirname, "../.env"));
  const { dryRun } = parseArgs(argv);
  const secret = env.STRIPE_SECRET_KEY?.trim();
  if (!dryRun && !secret) {
    console.error("Set STRIPE_SECRET_KEY (sk_test_…) before running, or pass --dry-run.");
    process.exitCode = 1;
    return;
  }
  await syncPrices({ secret, dryRun, fetchImpl, log: console });
}

const invokedDirectly =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (invokedDirectly) {
  await main();
}
