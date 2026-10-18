/**
 * Creates Stripe products + recurring prices for self-serve plans.
 *
 * Reads STRIPE_SECRET_KEY from the environment (or backend/.env). Never hardcode
 * keys — https://docs.stripe.com/keys-best-practices
 *
 * Usage: node scripts/stripe-create-prices.mjs
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

loadDotEnv(resolve(import.meta.dirname, "../.env"));

const secret = process.env.STRIPE_SECRET_KEY?.trim();
if (!secret) {
  console.error("Set STRIPE_SECRET_KEY (sk_test_… or sk_live_…) before running.");
  process.exit(1);
}

const STRIPE_API = "https://api.stripe.com/v1";

/** Keep in lockstep with src/modules/entitlements/plan-limits.ts PLAN_PRICES. */
const SKUS = [
  {
    id: "starter",
    name: "InsideMap Starter",
    description: "A working team with standard detection, API access and webhooks.",
    monthlyCents: 1_900,
    yearlyCents: 19_000,
  },
  {
    id: "growth",
    name: "InsideMap Growth",
    description: "Advanced detection, RBAC and analytics for a scaled operation.",
    monthlyCents: 4_900,
    yearlyCents: 49_000,
  },
  {
    id: "business",
    name: "InsideMap Business",
    description: "Higher volume and more seats when Growth is no longer enough.",
    monthlyCents: 14_900,
    yearlyCents: 149_000,
  },
];

const env = {};

for (const sku of SKUS) {
  const product = await stripeForm("/products", {
    name: sku.name,
    description: sku.description,
    tax_code: "txcd_10103100",
    "metadata[plan]": sku.id,
  });

  const month = await stripeForm("/prices", {
    product: product.id,
    currency: "eur",
    unit_amount: String(sku.monthlyCents),
    "recurring[interval]": "month",
    "metadata[plan]": sku.id,
    "metadata[interval]": "month",
  });
  const year = await stripeForm("/prices", {
    product: product.id,
    currency: "eur",
    unit_amount: String(sku.yearlyCents),
    "recurring[interval]": "year",
    "metadata[plan]": sku.id,
    "metadata[interval]": "year",
  });

  await stripeForm(`/products/${product.id}`, {
    default_price: month.id,
  });

  env[`STRIPE_PRICE_${sku.id.toUpperCase()}_MONTH`] = month.id;
  env[`STRIPE_PRICE_${sku.id.toUpperCase()}_YEAR`] = year.id;
  console.error(`Created ${sku.name} (${product.id})`);
}

console.log("");
console.log("# Paste into backend/.env — Enterprise stays contract, no Price.");
for (const [key, value] of Object.entries(env)) {
  console.log(`${key}=${value}`);
}

async function stripeForm(path, fields) {
  const response = await fetch(`${STRIPE_API}${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secret}`,
      "Stripe-Version": "2024-06-20",
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams(fields).toString(),
  });
  const body = await response.json();
  if (!response.ok) {
    throw new Error(body.error?.message ?? `Stripe ${path} failed (${response.status})`);
  }
  return body;
}

function loadDotEnv(file) {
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
