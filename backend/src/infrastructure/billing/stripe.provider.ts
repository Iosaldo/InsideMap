import { createHmac, timingSafeEqual } from "node:crypto";

import { Injectable } from "@nestjs/common";

import { AppError } from "../../common/errors/app-error";
import { AppConfigService } from "../../config/config.service";
import { ENV_PRICE_KEYS, lookupKeyFor } from "../../domain/accounts/price-map";
import type {
  BillingInvoice,
  BillingProvider,
  BillingWebhookEvent,
  CheckoutSessionInput,
} from "../../ports";

const STRIPE_API = "https://api.stripe.com/v1";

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
    const params: Record<string, string> = {
      mode: "subscription",
      success_url: input.successUrl,
      cancel_url: input.cancelUrl,
      client_reference_id: input.organizationId,
      "line_items[0][price]": price,
      "line_items[0][quantity]": "1",
      "metadata[organizationId]": input.organizationId,
      "metadata[plan]": input.plan,
      "metadata[interval]": input.interval,
      "subscription_data[metadata][organizationId]": input.organizationId,
      "subscription_data[metadata][plan]": input.plan,
      "subscription_data[metadata][interval]": input.interval,
    };
    if (input.customerId) {
      params.customer = input.customerId;
    } else {
      params.customer_email = input.email;
    }
    if (input.trialDays && input.trialDays > 0) {
      params["subscription_data[trial_period_days]"] = String(input.trialDays);
    }

    const session = await stripeForm<{ id: string; url: string | null }>(
      this.config.get("STRIPE_SECRET_KEY")!,
      "POST",
      "/checkout/sessions",
      params,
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
    await stripeForm(key, "POST", `/subscriptions/${externalSubscriptionId}`, {
      "items[0][id]": itemId,
      "items[0][price]": price,
      proration_behavior: "create_prorations",
      "metadata[plan]": plan,
      "metadata[interval]": interval,
    });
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

async function stripeForm<T>(
  secret: string,
  method: "GET" | "POST" | "DELETE",
  path: string,
  fields: Record<string, string>,
): Promise<T> {
  const url = `${STRIPE_API}${path}`;
  const init: RequestInit = {
    method,
    headers: {
      Authorization: `Bearer ${secret}`,
      "Stripe-Version": "2024-06-20",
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

  const body = (await response.json()) as T & { error?: { message?: string } };
  if (!response.ok) {
    throw AppError.dependencyUnavailable(body.error?.message ?? "Stripe request failed.");
  }
  return body;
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
