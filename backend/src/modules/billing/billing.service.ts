import { Inject, Injectable, Logger } from "@nestjs/common";

import { AppError } from "../../common/errors/app-error";
import { runWithOrganizationRls } from "../../infrastructure/prisma/rls-context";
import { AppConfigService } from "../../config/config.service";
import type { PaidPlan, Plan, SubscriptionStatus } from "../../domain/accounts/account";
import { PLANS } from "../../domain/accounts/account";
import {
  ACCOUNT_REPOSITORY,
  AUDIT_LOG,
  BILLING_PROVIDER,
  BILLING_STORE,
  CLOCK,
  EMAIL_SENDER,
  ID_GENERATOR,
  USER_REPOSITORY,
  type AccountRepository,
  type AuditLog,
  isBillingCustomerNotFoundError,
  type BillingInvoice,
  type BillingProvider,
  type BillingStore,
  type BillingWebhookEvent,
  type Clock,
  type EmailSender,
  type IdGenerator,
  type SubscriptionRecord,
  type UserRepository,
} from "../../ports";
import { EntitlementsService } from "../entitlements/entitlements.service";
import {
  ENTITLEMENT_KEYS,
  PLAN_LIMITS,
  PLAN_PRICES,
  type EntitlementKey,
} from "../entitlements/plan-limits";
import { planIntervalFromPrice } from "../../domain/accounts/price-map";

const HANDLED_EVENTS = new Set([
  "checkout.session.completed",
  "checkout.session.expired",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "customer.subscription.trial_will_end",
  "invoice.paid",
  "invoice.payment_failed",
  "invoice.payment_action_required",
]);

export interface BillingOverview {
  subscription: {
    plan: Plan;
    effectivePlan: Plan;
    status: SubscriptionStatus;
    billingProvider: SubscriptionRecord["billingProvider"];
    interval: SubscriptionRecord["interval"];
    writeAccess: boolean;
    cancelAtPeriodEnd: boolean;
    currentPeriodStart: number | null;
    currentPeriodEnd: number | null;
    trialEndsAt: number | null;
    trialDaysRemaining: number | null;
    trialLabel: string | null;
  };
  entitlements: Awaited<ReturnType<EntitlementsService["snapshot"]>>;
  usage: Awaited<ReturnType<EntitlementsService["usage"]>>;
  invoices: BillingInvoice[];
  stripeConfigured: boolean;
}

export interface PublicPlanView {
  id: Plan;
  name: string;
  recommended: boolean;
  monthlyCents: number | null;
  yearlyCents: number | null;
  fromMonthlyCents: number | null;
  contactSales: boolean;
  limits: (typeof PLAN_LIMITS)[Plan];
}

@Injectable()
export class BillingService {
  private readonly logger = new Logger(BillingService.name);

  constructor(
    @Inject(BILLING_STORE) private readonly store: BillingStore,
    @Inject(BILLING_PROVIDER) private readonly provider: BillingProvider,
    @Inject(ACCOUNT_REPOSITORY) private readonly accounts: AccountRepository,
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(AUDIT_LOG) private readonly audit: AuditLog,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(ID_GENERATOR) private readonly ids: IdGenerator,
    private readonly entitlements: EntitlementsService,
    private readonly config: AppConfigService,
    @Inject(EMAIL_SENDER) private readonly email: EmailSender,
  ) {}

  catalogue(): PublicPlanView[] {
    return PLANS.map((id) => ({
      id,
      name: labelOf(id),
      recommended: id === "growth",
      monthlyCents: id === "enterprise" ? null : PLAN_PRICES[id].monthlyCents,
      yearlyCents: PLAN_PRICES[id].yearlyCents,
      fromMonthlyCents: id === "enterprise" ? PLAN_PRICES.enterprise.monthlyCents : null,
      contactSales: id === "enterprise",
      limits: PLAN_LIMITS[id],
    }));
  }

  plan(id: string): PublicPlanView {
    const match = this.catalogue().find((plan) => plan.id === id);
    if (!match) throw AppError.notFound("plan");
    return match;
  }

  async ensureDefaultSubscription(organizationId: string, plan: Plan): Promise<SubscriptionRecord> {
    const existing = await this.store.findSubscription(organizationId);
    if (existing) return existing;
    const now = this.clock.now();
    return this.store.upsertSubscription({
      id: this.ids.generate("sub"),
      organizationId,
      plan,
      status: "active",
      billingProvider: plan === "enterprise" ? "contract" : "none",
      interval: "month",
      externalCustomerId: null,
      externalSubscriptionId: null,
      currentPeriodStart: now,
      currentPeriodEnd: now + 30 * 24 * 60 * 60 * 1000,
      cancelAtPeriodEnd: false,
      trialEndsAt: null,
      lastStripeEventCreated: null,
      createdAt: now,
      updatedAt: now,
    });
  }

  async overview(organizationId: string): Promise<BillingOverview> {
    await this.ensureDefaultSubscription(organizationId, "free");
    const resolved = await this.entitlements.resolve(organizationId);
    const subscription = resolved.subscription;
    const invoices = await this.listInvoicesOrEmpty(organizationId, subscription);

    const trial = trialView(subscription, this.clock.now());

    return {
      subscription: {
        plan: resolved.plan,
        effectivePlan: resolved.effectivePlan,
        status: resolved.status,
        billingProvider: subscription?.billingProvider ?? "none",
        interval: subscription?.interval ?? "month",
        writeAccess: resolved.writeAccess,
        cancelAtPeriodEnd: subscription?.cancelAtPeriodEnd ?? false,
        currentPeriodStart: subscription?.currentPeriodStart ?? null,
        currentPeriodEnd: subscription?.currentPeriodEnd ?? null,
        trialEndsAt: subscription?.trialEndsAt ?? null,
        trialDaysRemaining: trial.daysRemaining,
        trialLabel: trial.label,
      },
      entitlements: await this.entitlements.snapshot(organizationId),
      usage: await this.entitlements.usage(organizationId),
      invoices,
      stripeConfigured: this.provider.configured && Boolean(this.config.get("STRIPE_SECRET_KEY")),
    };
  }

  async checkout(
    actor: BillingActor,
    input: { plan: PaidPlan; interval: "month" | "year"; successUrl: string; cancelUrl: string },
  ): Promise<{ url: string }> {
    const organization = await this.accounts.findOrganizationById(actor.organizationId);
    if (!organization) throw AppError.notFound("organization");

    const user = actor.userId ? await this.users.findById(actor.userId) : null;
    const email = user?.email;
    if (!email) throw AppError.validation("Checkout requires a signed-in owner.");
    if (input.interval === "year") {
      throw AppError.validation("Annual billing is not available yet.");
    }

    const existing = await this.ensureDefaultSubscription(actor.organizationId, organization.plan);
    if (existing.billingProvider === "stripe" && existing.externalSubscriptionId) {
      await this.provider.updateSubscriptionPlan(existing.externalSubscriptionId, input.plan, input.interval);
      const now = this.clock.now();
      await this.store.upsertSubscription({
        ...existing,
        plan: input.plan,
        interval: input.interval,
        cancelAtPeriodEnd: false,
        updatedAt: now,
      });
      await this.accounts.updatePlan(actor.organizationId, input.plan);
      await this.recordAudit(actor, "billing.plan_changed", {
        plan: input.plan,
        interval: input.interval,
      });
      return { url: input.successUrl };
    }
    const trialDays = this.config.get("BILLING_TRIAL_DAYS");
    const storedCustomerId = existing.externalCustomerId;
    let customerId = await this.provider.ensureCustomer({
      organizationId: actor.organizationId,
      email,
      name: organization.name,
      existingCustomerId: storedCustomerId,
    });
    await this.persistCustomerId(existing, customerId);
    const checkoutInput = {
      organizationId: actor.organizationId,
      organizationName: organization.name,
      email,
      plan: input.plan,
      interval: input.interval,
      trialDays: trialDays > 0 ? trialDays : null,
      successUrl: input.successUrl,
      cancelUrl: input.cancelUrl,
    };

    let session: { url: string; sessionId: string };
    try {
      session = await this.provider.createCheckoutSession({ ...checkoutInput, customerId });
    } catch (error) {
      if (!isBillingCustomerNotFoundError(error) || customerId !== storedCustomerId) {
        throw error;
      }
      customerId = await this.provider.ensureCustomer({
        organizationId: actor.organizationId,
        email,
        name: organization.name,
        existingCustomerId: null,
      });
      await this.persistCustomerId(existing, customerId);
      session = await this.provider.createCheckoutSession({ ...checkoutInput, customerId });
    }

    await this.recordAudit(actor, "billing.checkout_started", {
      plan: input.plan,
      interval: input.interval,
    });

    return { url: session.url };
  }

  async portal(actor: BillingActor, returnUrl: string): Promise<{ url: string }> {
    const subscription = await this.store.findSubscription(actor.organizationId);
    if (!subscription?.externalCustomerId) {
      throw AppError.invalidState("subscription", "no Stripe customer", "open the billing portal");
    }
    const storedCustomerId = subscription.externalCustomerId;
    try {
      const session = await this.provider.createPortalSession({
        customerId: storedCustomerId,
        returnUrl,
      });
      await this.recordAudit(actor, "billing.portal_opened", {});
      return { url: session.url };
    } catch (error) {
      if (!isBillingCustomerNotFoundError(error)) throw error;
      const customerId = await this.recreateCustomerForActor(actor, subscription);
      const session = await this.provider.createPortalSession({
        customerId,
        returnUrl,
      });
      await this.recordAudit(actor, "billing.portal_opened", {});
      return { url: session.url };
    }
  }

  async cancel(actor: BillingActor, atPeriodEnd = true): Promise<BillingOverview> {
    const subscription = await this.store.findSubscription(actor.organizationId);
    if (!subscription?.externalSubscriptionId || subscription.billingProvider !== "stripe") {
      throw AppError.invalidState("subscription", "not a Stripe subscription", "cancel");
    }
    await this.provider.cancelSubscription(subscription.externalSubscriptionId, atPeriodEnd);
    const now = this.clock.now();
    await this.store.upsertSubscription({
      ...subscription,
      cancelAtPeriodEnd: atPeriodEnd,
      status: atPeriodEnd ? subscription.status : "canceled",
      updatedAt: now,
    });
    await this.recordAudit(actor, "subscription.canceled", { atPeriodEnd: String(atPeriodEnd) });
    return this.overview(actor.organizationId);
  }

  async reactivate(actor: BillingActor): Promise<BillingOverview> {
    const subscription = await this.store.findSubscription(actor.organizationId);
    if (!subscription?.externalSubscriptionId || subscription.billingProvider !== "stripe") {
      throw AppError.invalidState("subscription", "not a Stripe subscription", "reactivate");
    }
    await this.provider.resumeSubscription(subscription.externalSubscriptionId);
    await this.store.upsertSubscription({
      ...subscription,
      cancelAtPeriodEnd: false,
      status: subscription.status === "canceled" ? "active" : subscription.status,
      updatedAt: this.clock.now(),
    });
    await this.recordAudit(actor, "subscription.reactivated", {});
    return this.overview(actor.organizationId);
  }

  async applyOverride(
    actor: BillingActor,
    input: { key: EntitlementKey; numberValue?: number | null; boolValue?: boolean | null },
  ): Promise<void> {
    if (!ENTITLEMENT_KEYS.includes(input.key)) {
      throw AppError.validation("Unknown entitlement key.");
    }
    await this.store.upsertOverride({
      id: this.ids.generate("eov"),
      organizationId: actor.organizationId,
      key: input.key,
      numberValue: input.numberValue ?? null,
      boolValue: input.boolValue ?? null,
    });
    await this.recordAudit(actor, "enterprise.override_changed", {
      key: input.key,
      number: input.numberValue == null ? "" : String(input.numberValue),
      bool: input.boolValue == null ? "" : String(input.boolValue),
    });
  }

  async handleWebhook(rawBody: Buffer, signature: string | undefined): Promise<{ received: true }> {
    const event = this.provider.parseWebhook(rawBody, signature);
    // Claim/release run without a tenant: `billing_webhook_events` has no
    // organizationId and is not under RLS. Subscription writes below enter
    // `runWithOrganizationRls` once the org is known. The only remaining
    // bypass is `findSubscriptionByExternalId`, which Stripe identifies by
    // subscription id rather than organization.
    return this.applyWebhook(event);
  }

  private async applyWebhook(event: BillingWebhookEvent): Promise<{ received: true }> {
    const claimed = await this.store.claimWebhookEvent(event.id, event.type);
    if (!claimed) return { received: true };
    if (!HANDLED_EVENTS.has(event.type)) return { received: true };

    try {
      await this.dispatch(event);
    } catch (error) {
      try {
        await this.store.releaseWebhookEvent(event.id);
      } catch (releaseError) {
        this.logger.error(
          { error: releaseError, eventId: event.id },
          "failed to release billing webhook claim",
        );
      }
      this.logger.error({ error, eventId: event.id, type: event.type }, "billing webhook failed");
      throw error;
    }
    return { received: true };
  }

  private async dispatch(event: BillingWebhookEvent): Promise<void> {
    switch (event.type) {
      case "checkout.session.completed":
        await this.onCheckoutCompleted(event);
        return;
      case "checkout.session.expired":
        await this.onCheckoutExpired(event);
        return;
      case "customer.subscription.created":
      case "customer.subscription.updated":
        await this.onSubscriptionChanged(event, event.type === "customer.subscription.created");
        return;
      case "customer.subscription.deleted":
        await this.onSubscriptionDeleted(event);
        return;
      case "customer.subscription.trial_will_end":
        await this.onTrialWillEnd(event);
        return;
      case "invoice.paid":
        await this.onInvoicePaid(event);
        return;
      case "invoice.payment_failed":
        await this.onInvoiceFailed(event);
        return;
      case "invoice.payment_action_required":
        await this.onPaymentActionRequired(event);
        return;
    }
  }

  private async onCheckoutCompleted(event: BillingWebhookEvent): Promise<void> {
    const data = event.data;
    const organizationId = stringMeta(data, "organizationId") ?? stringField(data, "client_reference_id");
    const customerId = stringField(data, "customer");
    const subscriptionId = stringField(data, "subscription");
    if (!organizationId || !customerId) return;

    await this.withOrganization(organizationId, async () => {
      const existing = await this.store.findSubscription(organizationId);
      if (isStaleStripeEvent(existing, event.created)) {
        this.logStale(event, organizationId);
        return;
      }
      const now = this.clock.now();
      const plan = parsePlan(stringMeta(data, "plan")) ?? existing?.plan ?? "starter";
      const interval = parseInterval(stringMeta(data, "interval")) ?? existing?.interval ?? "month";

      await this.store.upsertSubscription({
        id: existing?.id ?? this.ids.generate("sub"),
        organizationId,
        plan,
        status: existing?.status ?? "incomplete",
        billingProvider: "stripe",
        interval,
        externalCustomerId: customerId,
        externalSubscriptionId: subscriptionId ?? existing?.externalSubscriptionId ?? null,
        currentPeriodStart: existing?.currentPeriodStart ?? now,
        currentPeriodEnd: existing?.currentPeriodEnd ?? now,
        cancelAtPeriodEnd: false,
        trialEndsAt: existing?.trialEndsAt ?? null,
        lastStripeEventCreated: watermark(existing, event.created),
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      });
      await this.accounts.updatePlan(organizationId, plan);
      await this.systemAudit(organizationId, "subscription.created", { plan });
    });
  }

  private async onCheckoutExpired(event: BillingWebhookEvent): Promise<void> {
    const data = event.data;
    const organizationId = stringMeta(data, "organizationId") ?? stringField(data, "client_reference_id");
    if (!organizationId) return;

    await this.withOrganization(organizationId, async () => {
      const existing = await this.store.findSubscription(organizationId);
      if (isStaleStripeEvent(existing, event.created)) {
        this.logStale(event, organizationId);
        return;
      }
      if (
        existing &&
        existing.billingProvider === "stripe" &&
        !existing.externalSubscriptionId &&
        (existing.status === "incomplete" || existing.status === "incomplete_expired")
      ) {
        await this.store.upsertSubscription({
          ...existing,
          status: "incomplete_expired",
          lastStripeEventCreated: watermark(existing, event.created),
          updatedAt: this.clock.now(),
        });
      }
      await this.systemAudit(organizationId, "checkout.expired", {
        session: stringField(data, "id") ?? "",
      });
    });
  }

  private async onSubscriptionChanged(event: BillingWebhookEvent, created: boolean): Promise<void> {
    const data = event.data;
    const externalId = stringField(data, "id");
    if (!externalId) return;

    const organizationId = await this.resolveOrganizationId(data, externalId);
    if (!organizationId) return;

    await this.withOrganization(organizationId, async () => {
      const existing = await this.store.findSubscription(organizationId);
      if (isStaleStripeEvent(existing, event.created)) {
        this.logStale(event, organizationId);
        return;
      }
      const status = mapStripeStatus(stringField(data, "status"));
      const fromPrice = planIntervalFromPrice({
        priceId: stringNested(data, ["items", "data", "0", "price", "id"]),
        lookupKey: stringNested(data, ["items", "data", "0", "price", "lookup_key"]),
        readEnv: (key) => envString(this.config.all, key),
      });
      // Price (lookup_key / id) wins over checkout metadata: the Customer
      // Portal changes the Price and leaves metadata.plan stale.
      const plan =
        fromPrice?.plan ??
        parsePlan(stringMeta(data, "plan")) ??
        existing?.plan ??
        "starter";
      const interval =
        fromPrice?.interval ??
        parseInterval(stringMeta(data, "interval")) ??
        parseInterval(stringNested(data, ["items", "data", "0", "price", "recurring", "interval"])) ??
        existing?.interval ??
        "month";
      const customerId = stringField(data, "customer") ?? existing?.externalCustomerId ?? null;
      const periodStart = unixMs(data.current_period_start) ?? existing?.currentPeriodStart ?? null;
      const periodEnd = unixMs(data.current_period_end) ?? existing?.currentPeriodEnd ?? null;
      const trialEndsAt = unixMs(data.trial_end);
      const now = this.clock.now();
      const previousPlan = existing?.plan;

      await this.store.upsertSubscription({
        id: existing?.id ?? this.ids.generate("sub"),
        organizationId,
        plan,
        status,
        billingProvider: "stripe",
        interval,
        externalCustomerId: customerId,
        externalSubscriptionId: externalId,
        currentPeriodStart: periodStart,
        currentPeriodEnd: periodEnd,
        cancelAtPeriodEnd: data.cancel_at_period_end === true,
        trialEndsAt,
        lastStripeEventCreated: watermark(existing, event.created),
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      });
      await this.accounts.updatePlan(organizationId, plan);

      if (created) {
        await this.systemAudit(organizationId, "subscription.created", { plan, status });
        return;
      }
      if (previousPlan && previousPlan !== plan) {
        const action = rank(plan) > rank(previousPlan) ? "subscription.upgraded" : "subscription.downgraded";
        await this.systemAudit(organizationId, action, { from: previousPlan, to: plan });
      }
    });
  }

  private async onSubscriptionDeleted(event: BillingWebhookEvent): Promise<void> {
    const data = event.data;
    const externalId = stringField(data, "id");
    if (!externalId) return;
    const organizationId = await this.resolveOrganizationId(data, externalId);
    if (!organizationId) return;

    await this.withOrganization(organizationId, async () => {
      const existing = await this.store.findSubscription(organizationId);
      if (!existing) return;
      if (isStaleStripeEvent(existing, event.created)) {
        this.logStale(event, organizationId);
        return;
      }
      const now = this.clock.now();
      await this.store.upsertSubscription({
        ...existing,
        status: "canceled",
        cancelAtPeriodEnd: false,
        lastStripeEventCreated: watermark(existing, event.created),
        updatedAt: now,
      });
      await this.accounts.updatePlan(existing.organizationId, existing.plan);
      await this.systemAudit(existing.organizationId, "subscription.canceled", { plan: existing.plan });
    });
  }

  private async onTrialWillEnd(event: BillingWebhookEvent): Promise<void> {
    // Product decision: no trial is offered. Stripe may still deliver this
    // for a historical trialing subscription — log only, do not change state.
    const data = event.data;
    const externalId = stringField(data, "id");
    if (!externalId) return;
    const organizationId = await this.resolveOrganizationId(data, externalId);
    this.logger.log(
      { eventId: event.id, organizationId, subscription: externalId, trialEnd: data.trial_end },
      "stripe trial_will_end (no-op; trials are not offered)",
    );
  }

  private async onInvoicePaid(event: BillingWebhookEvent): Promise<void> {
    const data = event.data;
    const customerId = stringField(data, "customer");
    const subscriptionId = subscriptionIdOf(data);
    const existing = subscriptionId
      ? await this.store.findSubscriptionByExternalId(subscriptionId)
      : null;
    if (!existing) return;

    await this.withOrganization(existing.organizationId, async () => {
      const current = await this.store.findSubscription(existing.organizationId);
      if (!current) return;
      if (isStaleStripeEvent(current, event.created)) {
        this.logStale(event, existing.organizationId);
        return;
      }
      if (current.status === "past_due" || current.status === "unpaid" || current.status === "incomplete") {
        await this.store.upsertSubscription({
          ...current,
          status: "active",
          externalCustomerId: customerId ?? current.externalCustomerId,
          lastStripeEventCreated: watermark(current, event.created),
          updatedAt: this.clock.now(),
        });
        return;
      }
      if (event.created != null) {
        await this.store.upsertSubscription({
          ...current,
          lastStripeEventCreated: watermark(current, event.created),
          updatedAt: this.clock.now(),
        });
      }
    });
  }

  private async onInvoiceFailed(event: BillingWebhookEvent): Promise<void> {
    const data = event.data;
    const subscriptionId = subscriptionIdOf(data);
    const existing = subscriptionId
      ? await this.store.findSubscriptionByExternalId(subscriptionId)
      : null;
    if (!existing) return;

    await this.withOrganization(existing.organizationId, async () => {
      const current = await this.store.findSubscription(existing.organizationId);
      if (!current) return;
      if (isStaleStripeEvent(current, event.created)) {
        this.logStale(event, existing.organizationId);
        return;
      }
      await this.store.upsertSubscription({
        ...current,
        status: "past_due",
        lastStripeEventCreated: watermark(current, event.created),
        updatedAt: this.clock.now(),
      });
      await this.systemAudit(current.organizationId, "payment.failed", {
        invoice: stringField(data, "id") ?? "",
      });
      await this.notifyPaymentFailed(current.organizationId);
    });
  }

  /**
   * Tells the owners their card was declined.
   *
   * Never throws: a mail problem must not make Stripe retry an event whose
   * subscription change is already stored.
   */
  private async notifyPaymentFailed(organizationId: string): Promise<void> {
    try {
      const url = `${this.config.get("CONSOLE_URL").replace(/\/+$/, "")}/settings/billing`;
      const members = await this.users.listOrganizationMembers(organizationId);
      for (const { user, membership } of members) {
        if (membership.role !== "owner" || membership.status !== "active" || user.status !== "active") continue;
        await this.email.send({
          to: user.email,
          subject: "Your InsideMap payment failed",
          body:
            "We could not charge the card for your InsideMap subscription.\n\n" +
            `Sign in and open Billing to update your payment method:\n${url}\n\n` +
            "InsideMap never asks for card details by email.",
        });
      }
    } catch (error) {
      this.logger.warn({ error, organizationId }, "payment failure email was not sent");
    }
  }

  private async onPaymentActionRequired(event: BillingWebhookEvent): Promise<void> {
    const data = event.data;
    const subscriptionId = subscriptionIdOf(data);
    const existing = subscriptionId
      ? await this.store.findSubscriptionByExternalId(subscriptionId)
      : null;
    const organizationId =
      existing?.organizationId ?? stringMeta(data, "organizationId") ?? null;
    if (!organizationId) {
      this.logger.warn(
        { eventId: event.id, invoice: stringField(data, "id") },
        "invoice.payment_action_required with no matching subscription",
      );
      return;
    }

    await this.withOrganization(organizationId, async () => {
      const current = await this.store.findSubscription(organizationId);
      if (isStaleStripeEvent(current, event.created)) {
        this.logStale(event, organizationId);
        return;
      }
      if (current && event.created != null) {
        await this.store.upsertSubscription({
          ...current,
          lastStripeEventCreated: watermark(current, event.created),
          updatedAt: this.clock.now(),
        });
      }
      await this.systemAudit(organizationId, "payment.action_required", {
        invoice: stringField(data, "id") ?? "",
      });
    });
  }

  private async resolveOrganizationId(
    data: Record<string, unknown>,
    externalSubscriptionId: string | null,
  ): Promise<string | null> {
    if (externalSubscriptionId) {
      const fromExternal = await this.store.findSubscriptionByExternalId(externalSubscriptionId);
      if (fromExternal?.organizationId) return fromExternal.organizationId;
    }
    return stringMeta(data, "organizationId");
  }

  private withOrganization<T>(organizationId: string, fn: () => Promise<T>): Promise<T> {
    return runWithOrganizationRls(organizationId, fn);
  }

  private logStale(event: BillingWebhookEvent, organizationId: string): void {
    this.logger.warn(
      { eventId: event.id, type: event.type, created: event.created, organizationId },
      "skipping stale stripe billing event",
    );
  }

  private async listInvoicesOrEmpty(
    organizationId: string,
    subscription: SubscriptionRecord | null,
  ): Promise<BillingInvoice[]> {
    if (!subscription?.externalCustomerId || !this.provider.configured) return [];
    try {
      return await this.provider.listInvoices(subscription.externalCustomerId);
    } catch (error) {
      if (!isBillingCustomerNotFoundError(error)) throw error;
      this.logger.warn(
        { organizationId, customerId: subscription.externalCustomerId },
        "stored Stripe customer is missing in the current mode; returning zero invoices",
      );
      return [];
    }
  }

  private async persistCustomerId(
    existing: SubscriptionRecord,
    customerId: string,
  ): Promise<SubscriptionRecord> {
    if (customerId === existing.externalCustomerId) return existing;
    return this.store.upsertSubscription({
      ...existing,
      externalCustomerId: customerId,
      updatedAt: this.clock.now(),
    });
  }

  private async recreateCustomerForActor(
    actor: BillingActor,
    existing: SubscriptionRecord,
  ): Promise<string> {
    const organization = await this.accounts.findOrganizationById(actor.organizationId);
    if (!organization) throw AppError.notFound("organization");
    const user = actor.userId ? await this.users.findById(actor.userId) : null;
    const email = user?.email;
    if (!email) throw AppError.validation("Opening the billing portal requires a signed-in owner.");
    const customerId = await this.provider.ensureCustomer({
      organizationId: actor.organizationId,
      email,
      name: organization.name,
      existingCustomerId: null,
    });
    await this.persistCustomerId(existing, customerId);
    return customerId;
  }

  private async recordAudit(
    actor: BillingActor,
    action: string,
    metadata: Record<string, string>,
  ): Promise<void> {
    try {
      await this.audit.record({
        id: this.ids.generate("aud"),
        organizationId: actor.organizationId,
        actorUserId: actor.userId,
        actorApiKeyId: null,
        actorEmail: null,
        actorName: "unknown",
        action,
        resourceType: "subscription",
        resourceId: actor.organizationId,
        status: "success",
        ip: actor.ip,
        userAgent: actor.userAgent,
        requestId: actor.requestId,
        metadata,
        occurredAt: this.clock.now(),
      });
    } catch (error) {
      this.logger.warn({ error, action }, "billing audit write failed");
    }
  }

  private async systemAudit(
    organizationId: string,
    action: string,
    metadata: Record<string, string>,
  ): Promise<void> {
    try {
      await this.audit.record({
        id: this.ids.generate("aud"),
        organizationId,
        actorUserId: null,
        actorApiKeyId: null,
        actorEmail: null,
        actorName: "stripe",
        action,
        resourceType: "subscription",
        resourceId: organizationId,
        status: action === "payment.failed" ? "failure" : "success",
        ip: null,
        userAgent: null,
        requestId: null,
        metadata,
        occurredAt: this.clock.now(),
      });
    } catch (error) {
      this.logger.warn({ error, action }, "billing audit write failed");
    }
  }
}

export interface BillingActor {
  organizationId: string;
  userId: string | null;
  ip: string | null;
  userAgent: string | null;
  requestId: string | null;
}

function labelOf(plan: Plan): string {
  return plan.charAt(0).toUpperCase() + plan.slice(1);
}

function trialView(
  subscription: SubscriptionRecord | null,
  now: number,
): { daysRemaining: number | null; label: string | null } {
  if (!subscription || subscription.status !== "trialing" || !subscription.trialEndsAt) {
    if (subscription?.status === "incomplete_expired") {
      return { daysRemaining: 0, label: "Trial expired" };
    }
    return { daysRemaining: null, label: null };
  }
  const remainingMs = subscription.trialEndsAt - now;
  if (remainingMs <= 0) return { daysRemaining: 0, label: "Trial expired" };
  const days = Math.ceil(remainingMs / (24 * 60 * 60 * 1000));
  if (days <= 1) return { daysRemaining: days, label: "Trial ending today" };
  return { daysRemaining: days, label: `${days} days remaining` };
}

function stringField(data: Record<string, unknown>, key: string): string | null {
  const value = data[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function stringMeta(data: Record<string, unknown>, key: string): string | null {
  const metadata = data.metadata;
  if (!metadata || typeof metadata !== "object") return null;
  const value = (metadata as Record<string, unknown>)[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function stringNested(data: Record<string, unknown>, path: string[]): string | null {
  let current: unknown = data;
  for (const key of path) {
    if (current == null) return null;
    if (Array.isArray(current)) {
      const index = Number(key);
      current = current[index];
      continue;
    }
    if (typeof current !== "object") return null;
    current = (current as Record<string, unknown>)[key];
  }
  return typeof current === "string" && current.length > 0 ? current : null;
}

function unixMs(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value * 1000 : null;
}

function parsePlan(value: string | null): Plan | null {
  if (value && (PLANS as readonly string[]).includes(value)) return value as Plan;
  return null;
}

function parseInterval(value: string | null): "month" | "year" | null {
  if (value === "month" || value === "year") return value;
  return null;
}

function mapStripeStatus(value: string | null): SubscriptionStatus {
  switch (value) {
    case "trialing":
    case "active":
    case "past_due":
    case "canceled":
    case "incomplete":
    case "incomplete_expired":
    case "unpaid":
      return value;
    default:
      return "incomplete";
  }
}

function envString(config: Record<string, unknown>, key: string): string | undefined {
  const value = config[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function rank(plan: Plan): number {
  return { free: 0, starter: 1, growth: 2, business: 3, enterprise: 4 }[plan];
}

function isStaleStripeEvent(
  existing: SubscriptionRecord | null,
  eventCreated: number | null,
): boolean {
  if (eventCreated == null || existing?.lastStripeEventCreated == null) return false;
  return eventCreated < existing.lastStripeEventCreated;
}

function watermark(
  existing: SubscriptionRecord | null,
  eventCreated: number | null,
): number | null {
  if (eventCreated == null) return existing?.lastStripeEventCreated ?? null;
  if (existing?.lastStripeEventCreated == null) return eventCreated;
  return Math.max(existing.lastStripeEventCreated, eventCreated);
}

function subscriptionIdOf(data: Record<string, unknown>): string | null {
  const value = data.subscription;
  if (typeof value === "string" && value.length > 0) return value;
  if (value && typeof value === "object" && "id" in value) {
    const id = (value as { id?: unknown }).id;
    if (typeof id === "string" && id.length > 0) return id;
  }
  return null;
}
