import { createHmac, timingSafeEqual } from "node:crypto";

import { Injectable } from "@nestjs/common";

import { AppError } from "../../common/errors/app-error";
import { AppConfigService } from "../../config/config.service";
import { ENV_PRICE_KEYS, lookupKeyFor } from "../../domain/accounts/price-map";
import {
  BillingCustomerNotFoundError,
  type BillingInvoice,
  type BillingProvider,
  type BillingWebhookEvent,
  type CheckoutSessionInput,
} from "../../ports";

const STRIPE_API = "https://api.stripe.com/v1";
const STRIPE_VERSION = "2024-06-20";
// Accounts with Managed Payments refuse Checkout below this version.
const STRIPE_CHECKOUT_VERSION = "2025-03-31.basil";

@Injectable()
export class StripeBillingProvider implements BillingProvider {
  constructor(private readonly config: AppConfigService) {}

  get configured(): boolean {
    // Checkout, the portal, and plan changes call the Stripe API with the secret
    // key. The webhook secret is only required when an event arrives.
    return Boolean(this.config.get("STRIPE_SECRET_KEY"));
  }

  async createCheckoutSession(
    input: CheckoutSessionInput,
  ): Promise<{ url: string; sessionId: string }> {
    this.requireConfigured();
    const price = await resolvePriceId(this.config, input.plan, input.interval);
    if (!input.customerId) {
      throw AppError.dependencyUnavailable("Checkout requires a Stripe customer for this organization.");
    }
    const params: Record<string, string> = {
      mode: "subscription",
      // InsideMap is the seller and handles tax itself (BILLING_AUTOMATIC_TAX).
      "managed_payments[enabled]": "false",
      success_url: input.successUrl,
      cancel_url: input.cancelUrl,
      client_reference_id: input.organizationId,
      customer: input.customerId,
      locale: "pt",
      billing_address_collection: "required",
      allow_promotion_codes: "true",
      "tax_id_collection[enabled]": "true",
      "customer_update[address]": "auto",
      "customer_update[name]": "auto",
      "line_items[0][price]": price,
      "line_items[0][quantity]": "1",
      "metadata[organizationId]": input.organizationId,
      "metadata[plan]": input.plan,
      "metadata[interval]": input.interval,
      "subscription_data[metadata][organizationId]": input.organizationId,
      "subscription_data[metadata][plan]": input.plan,
      "subscription_data[metadata][interval]": input.interval,
    };
    applyAutomaticTax(params, this.config);
    if (input.trialDays && input.trialDays > 0) {
      params["subscription_data[trial_period_days]"] = String(input.trialDays);
    }

    const session = await stripeForm<{ id: string; url: string | null }>(
      this.config.get("STRIPE_SECRET_KEY")!,
      "POST",
      "/checkout/sessions",
      params,
      STRIPE_CHECKOUT_VERSION,
    );
    if (!session.url) {
      throw AppError.dependencyUnavailable("Stripe did not return a checkout URL.");
    }
    return { url: session.url, sessionId: session.id };
  }

  async createPortalSession(input: {
    customerId: string;
    returnUrl: string;
  }): Promise<{ url: string }> {
    this.requireConfigured();
    const session = await stripeForm<{ url: string }>(
      this.config.get("STRIPE_SECRET_KEY")!,
      "POST",
      "/billing_portal/sessions",
      { customer: input.customerId, return_url: input.returnUrl },
    );
    return { url: session.url };
  }

  async updateSubscriptionPlan(
    externalSubscriptionId: string,
    plan: "starter" | "growth" | "business",
    interval: "month" | "year",
  ): Promise<void> {
    this.requireConfigured();
    const key = this.config.get("STRIPE_SECRET_KEY")!;
    const price = await resolvePriceId(this.config, plan, interval);
    const current = await stripeForm<{ items?: { data?: Array<{ id?: string }> } }>(
      key,
      "GET",
      `/subscriptions/${externalSubscriptionId}`,
      {},
    );
    const itemId = current.items?.data?.[0]?.id;
    if (!itemId) {
      throw AppError.dependencyUnavailable("Stripe subscription has no item to change.");
    }
    const update: Record<string, string> = {
      "items[0][id]": itemId,
      "items[0][price]": price,
      proration_behavior: "create_prorations",
      "metadata[plan]": plan,
      "metadata[interval]": interval,
    };
    applyAutomaticTax(update, this.config);
    await stripeForm(key, "POST", `/subscriptions/${externalSubscriptionId}`, update);
  }

  async ensureCustomer(input: {
    organizationId: string;
    email: string;
    name: string;
    existingCustomerId: string | null;
  }): Promise<string> {
    this.requireConfigured();
    const key = this.config.get("STRIPE_SECRET_KEY")!;
    if (input.existingCustomerId) {
      const existing = await retrieveCustomerIfPresent(key, input.existingCustomerId);
      if (existing) return existing;
    }

    const found = await findCustomer(key, input.organizationId, input.email);
    if (found) return found;

    const created = await stripeForm<{ id: string }>(key, "POST", "/customers", {
      email: input.email,
      name: input.name,
      "preferred_locales[0]": "pt",
      "metadata[organizationId]": input.organizationId,
    });
    return created.id;
  }

  async cancelSubscription(externalSubscriptionId: string, atPeriodEnd: boolean): Promise<void> {
    this.requireConfigured();
    const key = this.config.get("STRIPE_SECRET_KEY")!;
    if (atPeriodEnd) {
      await stripeForm(key, "POST", `/subscriptions/${externalSubscriptionId}`, {
        cancel_at_period_end: "true",
      });
      return;
    }
    await stripeForm(key, "DELETE", `/subscriptions/${externalSubscriptionId}`, {});
  }

  async resumeSubscription(externalSubscriptionId: string): Promise<void> {
    this.requireConfigured();
    await stripeForm(this.config.get("STRIPE_SECRET_KEY")!, "POST", `/subscriptions/${externalSubscriptionId}`, {
      cancel_at_period_end: "false",
    });
  }

  async listInvoices(customerId: string): Promise<BillingInvoice[]> {
    this.requireConfigured();
    const payload = await stripeForm<{
      data: Array<{
        id: string;
        amount_paid: number;
        currency: string;
        status: string | null;
        created: number;
        hosted_invoice_url: string | null;
        period_start: number | null;
        period_end: number | null;
      }>;
    }>(this.config.get("STRIPE_SECRET_KEY")!, "GET", `/invoices?customer=${encodeURIComponent(customerId)}&limit=24`, {});

    return payload.data.map((row) => ({
      id: row.id,
      amountPaidCents: row.amount_paid,
      currency: row.currency,
      status: row.status ?? "unknown",
      createdAt: row.created * 1000,
      hostedInvoiceUrl: row.hosted_invoice_url,
      periodStart: row.period_start ? row.period_start * 1000 : null,
      periodEnd: row.period_end ? row.period_end * 1000 : null,
    }));
  }

  parseWebhook(rawBody: Buffer, signature: string | undefined): BillingWebhookEvent {
    const secret = this.config.get("STRIPE_WEBHOOK_SECRET");
    if (!secret) throw AppError.unauthenticated("Billing webhook is not configured.");
    if (!signature) throw AppError.invalidSignature();

    const tolerance = this.config.get("WEBHOOK_TOLERANCE_SECONDS");
    verifyStripeSignature(rawBody, signature, secret, tolerance, Date.now());

    let parsed: {
      id?: string;
      type?: string;
      created?: number;
      data?: { object?: Record<string, unknown> };
    };
    try {
      parsed = JSON.parse(rawBody.toString("utf8")) as typeof parsed;
    } catch {
      throw AppError.invalidPayload("The billing webhook body is not JSON.");
    }
    if (!parsed.id || !parsed.type) {
      throw AppError.invalidPayload("The billing webhook is missing id or type.");
    }
    const object = parsed.data?.object ?? {};
    const created =
      typeof parsed.created === "number" && Number.isFinite(parsed.created) ? parsed.created : null;
    return { id: parsed.id, type: parsed.type, created, data: object };
  }

  private requireConfigured(): void {
    if (!this.configured) {
      throw AppError.dependencyUnavailable("Stripe billing is not configured.");
    }
  }
}

function applyAutomaticTax(params: Record<string, string>, config: AppConfigService): void {
  if (config.get("BILLING_AUTOMATIC_TAX")) {
    params["automatic_tax[enabled]"] = "true";
  }
}

async function resolvePriceId(
  config: AppConfigService,
  plan: "starter" | "growth" | "business",
  interval: "month" | "year",
): Promise<string> {
  const envKey = ENV_PRICE_KEYS[plan][interval];
  const fromEnv = config.get(envKey);
  if (fromEnv) return fromEnv;
  if (interval === "year") {
    throw AppError.validation("Annual billing is not available yet.");
  }

  const lookupKey = lookupKeyFor(plan, interval);
  const secret = config.get("STRIPE_SECRET_KEY")!;
  const payload = await stripeForm<{ data?: Array<{ id?: string }> }>(
    secret,
    "GET",
    `/prices?lookup_keys[0]=${encodeURIComponent(lookupKey)}&active=true`,
    {},
  );
  const id = payload.data?.[0]?.id;
  if (!id) {
    throw AppError.dependencyUnavailable(
      `Stripe price ${lookupKey} is not configured (set ${envKey} or create the Price with that lookup_key).`,
    );
  }
  return id;
}

async function retrieveCustomerIfPresent(secret: string, customerId: string): Promise<string | null> {
  try {
    const customer = await stripeForm<{ id: string; deleted?: boolean }>(
      secret,
      "GET",
      `/customers/${encodeURIComponent(customerId)}`,
      {},
    );
    if (customer.deleted) return null;
    return customer.id;
  } catch (error) {
    if (error instanceof BillingCustomerNotFoundError) return null;
    throw error;
  }
}

async function findCustomer(
  secret: string,
  organizationId: string,
  email: string,
): Promise<string | null> {
  const query = `metadata["organizationId"]:"${organizationId.replace(/"/g, "")}"`;
  try {
    const searched = await stripeForm<{ data?: Array<{ id?: string }> }>(
      secret,
      "GET",
      `/customers/search?query=${encodeURIComponent(query)}`,
      {},
    );
    const hit = searched.data?.[0]?.id;
    if (hit) return hit;
  } catch {
    // Search is optional; fall through to email list.
  }

  const listed = await stripeForm<{ data?: Array<{ id?: string; metadata?: Record<string, string> }> }>(
    secret,
    "GET",
    `/customers?email=${encodeURIComponent(email)}&limit=10`,
    {},
  );
  const match = listed.data?.find((row) => row.metadata?.organizationId === organizationId);
  return match?.id ?? null;
}

async function stripeForm<T>(
  secret: string,
  method: "GET" | "POST" | "DELETE",
  path: string,
  fields: Record<string, string>,
  version = STRIPE_VERSION,
): Promise<T> {
  const url = `${STRIPE_API}${path}`;
  const init: RequestInit = {
    method,
    headers: {
      Authorization: `Bearer ${secret}`,
      "Stripe-Version": version,
    },
  };
  if (method !== "GET") {
    init.headers = {
      ...init.headers,
      "Content-Type": "application/x-www-form-urlencoded",
    };
    init.body = new URLSearchParams(fields).toString();
  }

  let response: Response;
  try {
    response = await fetch(url, init);
  } catch {
    throw AppError.dependencyUnavailable("Stripe is unreachable.");
  }

  const body = (await response.json()) as T & {
    error?: { code?: string; message?: string; param?: string };
  };
  if (!response.ok) {
    throw mapStripeError(body.error);
  }
  return body;
}

function mapStripeError(error?: { code?: string; message?: string; param?: string }): Error {
  if (error && isMissingStripeCustomer(error)) {
    return new BillingCustomerNotFoundError(customerIdFromStripeMessage(error.message));
  }
  return AppError.dependencyUnavailable(error?.message ?? "Stripe request failed.");
}

/**
 * Stripe `resource_missing` for a Customer: Checkout, portal, invoices, and
 * retrieve all use this code. Other missing resources (prices, subscriptions)
 * stay `dependency_unavailable`.
 */
function isMissingStripeCustomer(error?: { code?: string; message?: string; param?: string }): boolean {
  if (!error || error.code !== "resource_missing") return false;
  if (error.param === "customer") return true;
  return /no such customer/i.test(error.message ?? "");
}

function customerIdFromStripeMessage(message: string | undefined): string | null {
  const match = message?.match(/no such customer:\s*'([^']+)'/i);
  return match?.[1] ?? null;
}

export function verifyStripeSignature(
  rawBody: Buffer,
  header: string,
  secret: string,
  toleranceSeconds: number,
  nowMs: number,
): void {
  const parts = Object.fromEntries(
    header.split(",").map((piece) => {
      const eq = piece.indexOf("=");
      const name = (eq === -1 ? piece : piece.slice(0, eq)).trim();
      const value = eq === -1 ? "" : piece.slice(eq + 1);
      return [name, value] as [string, string];
    }),
  );
  const timestamp = parts.t;
  const signatures = header
    .split(",")
    .filter((piece) => piece.trim().startsWith("v1="))
    .map((piece) => piece.trim().slice(3));

  if (!timestamp || signatures.length === 0) throw AppError.invalidSignature();

  const age = Math.abs(nowMs / 1000 - Number(timestamp));
  if (!Number.isFinite(Number(timestamp)) || age > toleranceSeconds) {
    throw AppError.invalidSignature();
  }

  const expected = createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody.toString("utf8")}`)
    .digest("hex");
  const expectedBuf = Buffer.from(expected, "utf8");

  const matched = signatures.some((candidate) => {
    const got = Buffer.from(candidate, "utf8");
    return got.length === expectedBuf.length && timingSafeEqual(got, expectedBuf);
  });
  if (!matched) throw AppError.invalidSignature();
}
