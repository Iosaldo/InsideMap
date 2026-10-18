import { Inject, Injectable, Logger } from "@nestjs/common";

import { AppError } from "../../common/errors/app-error";
import { runWithRls } from "../../infrastructure/prisma/rls-context";
import { AppConfigService } from "../../config/config.service";
import type { PaidPlan, Plan, SubscriptionStatus } from "../../domain/accounts/account";
import { PLANS } from "../../domain/accounts/account";
import {
  ACCOUNT_REPOSITORY,
  AUDIT_LOG,
  BILLING_PROVIDER,
  BILLING_STORE,
  CLOCK,
  ID_GENERATOR,
  USER_REPOSITORY,
  type AccountRepository,
  type AuditLog,
  type BillingInvoice,
  type BillingProvider,
  type BillingStore,
  type BillingWebhookEvent,
  type Clock,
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

const HANDLED_EVENTS = new Set([
  "checkout.session.completed",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "invoice.paid",
  "invoice.payment_failed",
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
      createdAt: now,
      updatedAt: now,
    });
  }

  async overview(organizationId: string): Promise<BillingOverview> {
    await this.ensureDefaultSubscription(organizationId, "free");
    const resolved = await this.entitlements.resolve(organizationId);
    const subscription = resolved.subscription;
    const invoices =
      subscription?.externalCustomerId && this.provider.configured
        ? await this.provider.listInvoices(subscription.externalCustomerId)
        : [];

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

    const session = await this.provider.createCheckoutSession({
      organizationId: actor.organizationId,
      organizationName: organization.name,
      email,
      plan: input.plan,
      interval: input.interval,
      trialDays: existing.billingProvider === "stripe" ? null : trialDays,
      successUrl: input.successUrl,
      cancelUrl: input.cancelUrl,
      customerId: existing.externalCustomerId,
    });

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
    const session = await this.provider.createPortalSession({
      customerId: subscription.externalCustomerId,
      returnUrl,
    });
    await this.recordAudit(actor, "billing.portal_opened", {});
    return { url: session.url };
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
    // Signature already proved this came from Stripe. The organization is inside
    // the event, so the lookup cannot be filtered by a tenant yet.
    return runWithRls({ bypass: true }, () => this.applyWebhook(event));
  }

  private async applyWebhook(event: BillingWebhookEvent): Promise<{ received: true }> {
    const claimed = await this.store.claimWebhookEvent(event.id, event.type);
    if (!claimed) return { received: true };
    if (!HANDLED_EVENTS.has(event.type)) return { received: true };

    try {
      await this.dispatch(event);
    } catch (error) {
      this.logger.error({ error, eventId: event.id, type: event.type }, "billing webhook failed");
      throw error;
    }
    return { received: true };
  }

  private async dispatch(event: BillingWebhookEvent): Promise<void> {
    switch (event.type) {
      case "checkout.session.completed":
        await this.onCheckoutCompleted(event.data);
        return;
      case "customer.subscription.created":
      case "customer.subscription.updated":
        await this.onSubscriptionChanged(event.data, event.type === "customer.subscription.created");
        return;
      case "customer.subscription.deleted":
        await this.onSubscriptionDeleted(event.data);
        return;
      case "invoice.paid":
        await this.onInvoicePaid(event.data);
        return;
      case "invoice.payment_failed":
        await this.onInvoiceFailed(event.data);
        return;
    }
  }

  private async onCheckoutCompleted(data: Record<string, unknown>): Promise<void> {
    const organizationId = stringMeta(data, "organizationId") ?? stringField(data, "client_reference_id");
    const customerId = stringField(data, "customer");
    const subscriptionId = stringField(data, "subscription");
    if (!organizationId || !customerId) return;

    const existing = await this.store.findSubscription(organizationId);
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
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    });
    await this.accounts.updatePlan(organizationId, plan);
    await this.systemAudit(organizationId, "subscription.created", { plan });
  }

  private async onSubscriptionChanged(data: Record<string, unknown>, created: boolean): Promise<void> {
    const externalId = stringField(data, "id");
    if (!externalId) return;

    const fromExternal = await this.store.findSubscriptionByExternalId(externalId);
    const organizationId =
      fromExternal?.organizationId ?? stringMeta(data, "organizationId") ?? null;
    if (!organizationId) return;

    const existing = fromExternal ?? (await this.store.findSubscription(organizationId));
    const status = mapStripeStatus(stringField(data, "status"));
    const plan =
      parsePlan(stringMeta(data, "plan")) ??
      planFromPrice(stringNested(data, ["items", "data", "0", "price", "id"])) ??
      existing?.plan ??
      "starter";
    const interval =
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
  }

  private async onSubscriptionDeleted(data: Record<string, unknown>): Promise<void> {
    const externalId = stringField(data, "id");
    if (!externalId) return;
    const existing = await this.store.findSubscriptionByExternalId(externalId);
    if (!existing) return;
    const now = this.clock.now();
    await this.store.upsertSubscription({
      ...existing,
      status: "canceled",
      cancelAtPeriodEnd: false,
      updatedAt: now,
    });
    await this.accounts.updatePlan(existing.organizationId, existing.plan);
    await this.systemAudit(existing.organizationId, "subscription.canceled", { plan: existing.plan });
  }

  private async onInvoicePaid(data: Record<string, unknown>): Promise<void> {
    const customerId = stringField(data, "customer");
    const subscriptionId = stringField(data, "subscription");
    const existing = subscriptionId
      ? await this.store.findSubscriptionByExternalId(subscriptionId)
      : null;
    if (!existing) return;
    if (existing.status === "past_due" || existing.status === "unpaid" || existing.status === "incomplete") {
      await this.store.upsertSubscription({
        ...existing,
        status: "active",
        externalCustomerId: customerId ?? existing.externalCustomerId,
        updatedAt: this.clock.now(),
      });
    }
  }

  private async onInvoiceFailed(data: Record<string, unknown>): Promise<void> {
    const subscriptionId = stringField(data, "subscription");
    const existing = subscriptionId
      ? await this.store.findSubscriptionByExternalId(subscriptionId)
      : null;
    if (!existing) return;
    await this.store.upsertSubscription({
      ...existing,
      status: "past_due",
      updatedAt: this.clock.now(),
    });
    await this.systemAudit(existing.organizationId, "payment.failed", { invoice: stringField(data, "id") ?? "" });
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

function planFromPrice(_priceId: string | null): Plan | null {
  return null;
}

function rank(plan: Plan): number {
  return { free: 0, starter: 1, growth: 2, business: 3, enterprise: 4 }[plan];
}
