import { Injectable } from "@nestjs/common";

import { AppError } from "../../common/errors/app-error";
import type {
  BillingInvoice,
  BillingProvider,
  BillingWebhookEvent,
  CheckoutSessionInput,
} from "../../ports";

/**
 * Billing adapter for tests and local runs without Stripe keys.
 *
 * Checkout returns a local URL. Webhooks accept JSON when the signature header
 * is `whsec_test`. Never used as a payment confirmation in production — the
 * Stripe provider is selected when keys are present.
 */
@Injectable()
export class MemoryBillingProvider implements BillingProvider {
  readonly configured = true;
  private readonly customers = new Map<string, string>();

  async ensureCustomer(input: {
    organizationId: string;
    email: string;
    name: string;
    existingCustomerId: string | null;
  }): Promise<string> {
    if (input.existingCustomerId) {
      this.customers.set(input.organizationId, input.existingCustomerId);
      return input.existingCustomerId;
    }
    const existing = this.customers.get(input.organizationId);
    if (existing) return existing;
    const id = `cus_mem_${input.organizationId}`;
    this.customers.set(input.organizationId, id);
    return id;
  }

  async createCheckoutSession(
    input: CheckoutSessionInput,
  ): Promise<{ url: string; sessionId: string }> {
    const sessionId = `cs_test_${input.organizationId}_${input.plan}_${input.interval}`;
    return {
      sessionId,
      url: `${input.successUrl}${input.successUrl.includes("?") ? "&" : "?"}session_id=${sessionId}`,
    };
  }

  async createPortalSession(input: { customerId: string; returnUrl: string }): Promise<{ url: string }> {
    return { url: `${input.returnUrl}${input.returnUrl.includes("?") ? "&" : "?"}portal=1&customer=${input.customerId}` };
  }

  async updateSubscriptionPlan(
    _externalSubscriptionId: string,
    _plan: "starter" | "growth" | "business",
    _interval: "month" | "year",
  ): Promise<void> {
    return;
  }

  async cancelSubscription(_externalSubscriptionId: string, _atPeriodEnd: boolean): Promise<void> {
    return;
  }

  async resumeSubscription(_externalSubscriptionId: string): Promise<void> {
    return;
  }

  async listInvoices(_customerId: string): Promise<BillingInvoice[]> {
    return [];
  }

  parseWebhook(rawBody: Buffer, signature: string | undefined): BillingWebhookEvent {
    if (signature !== "whsec_test") throw AppError.invalidSignature();
    let parsed: {
      id?: string;
      type?: string;
      created?: unknown;
      data?: Record<string, unknown> | { object?: Record<string, unknown> };
    };
    try {
      parsed = JSON.parse(rawBody.toString("utf8")) as typeof parsed;
    } catch {
      throw AppError.invalidPayload("The billing webhook body is not JSON.");
    }
    if (!parsed.id || !parsed.type) {
      throw AppError.invalidPayload("The billing webhook is missing id or type.");
    }
    const data =
      parsed.data && "object" in parsed.data && parsed.data.object
        ? (parsed.data.object as Record<string, unknown>)
        : ((parsed.data as Record<string, unknown> | undefined) ?? {});
    return { id: parsed.id, type: parsed.type, created: unixSeconds(parsed), data };
  }
}

function unixSeconds(parsed: { created?: unknown }): number | null {
  return typeof parsed.created === "number" && Number.isFinite(parsed.created) ? parsed.created : null;
}
