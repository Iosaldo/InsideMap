import { Logger } from "@nestjs/common";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AppConfigService } from "../../config/config.service";
import { AppError } from "../../common/errors/app-error";
import { BillingCustomerNotFoundError } from "../../ports";
import type {
  AccountRepository,
  AuditLog,
  BillingProvider,
  BillingStore,
  Clock,
  EmailSender,
  IdGenerator,
  SubscriptionRecord,
  UserRecord,
  UserRepository,
} from "../../ports";
import { PLAN_LIMITS } from "../entitlements/plan-limits";
import type { EntitlementsService } from "../entitlements/entitlements.service";
import { BillingService, type BillingActor } from "./billing.service";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("BillingService.overview", () => {
  it("returns zero invoices and logs a warning when the stored customer is missing", async () => {
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    const sub = subscription();
    const listInvoices = vi.fn(async () => {
      throw new BillingCustomerNotFoundError("cus_stale");
    });
    const { service } = makeService({
      subscription: sub,
      provider: { listInvoices },
    });

    const overview = await service.overview("org_1");

    expect(overview.invoices).toEqual([]);
    expect(listInvoices).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: "org_1", customerId: "cus_stale" }),
      expect.stringMatching(/missing in the current mode/i),
    );
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/sk_(live|test)_/);
  });

  it("still throws when invoices fail for a reason other than a missing customer", async () => {
    const { service } = makeService({
      subscription: subscription(),
      provider: {
        listInvoices: vi.fn(async () => {
          throw AppError.dependencyUnavailable("Stripe is down");
        }),
      },
    });

    await expect(service.overview("org_1")).rejects.toMatchObject({ code: "dependency_unavailable" });
  });
});

describe("BillingService.checkout", () => {
  it("recreates and persists the customer when the stored id is missing", async () => {
    const existing = subscription();
    const ensureCustomer = vi.fn(async (input: { existingCustomerId: string | null }) => {
      if (input.existingCustomerId === "cus_stale") return "cus_live";
      throw new Error(`unexpected ensureCustomer ${String(input.existingCustomerId)}`);
    });
    const createCheckoutSession = vi.fn(async () => ({
      url: "https://checkout.test/cs_live",
      sessionId: "cs_live",
    }));
    const upsertSubscription = vi.fn(async (record: SubscriptionRecord) => record);
    const { service } = makeService({
      subscription: existing,
      store: { upsertSubscription },
      provider: { ensureCustomer, createCheckoutSession },
    });

    await expect(service.checkout(actor(), checkoutInput())).resolves.toEqual({
      url: "https://checkout.test/cs_live",
    });
    expect(ensureCustomer).toHaveBeenCalledTimes(1);
    expect(ensureCustomer).toHaveBeenCalledWith(expect.objectContaining({ existingCustomerId: "cus_stale" }));
    expect(upsertSubscription).toHaveBeenCalledWith(
      expect.objectContaining({ externalCustomerId: "cus_live", organizationId: "org_1" }),
    );
    expect(createCheckoutSession).toHaveBeenCalledOnce();
    expect(createCheckoutSession).toHaveBeenCalledWith(
      expect.objectContaining({ customerId: "cus_live" }),
    );
  });

  it("retries checkout once when ensureCustomer returned the stale id", async () => {
    const existing = subscription();
    const ensureCustomer = vi
      .fn()
      .mockResolvedValueOnce("cus_stale")
      .mockResolvedValueOnce("cus_live");
    const createCheckoutSession = vi
      .fn()
      .mockRejectedValueOnce(new BillingCustomerNotFoundError("cus_stale"))
      .mockResolvedValueOnce({ url: "https://checkout.test/cs_live", sessionId: "cs_live" });
    const upsertSubscription = vi.fn(async (record: SubscriptionRecord) => record);
    const { service } = makeService({
      subscription: existing,
      store: { upsertSubscription },
      provider: { ensureCustomer, createCheckoutSession },
    });

    await expect(service.checkout(actor(), checkoutInput())).resolves.toEqual({
      url: "https://checkout.test/cs_live",
    });
    expect(ensureCustomer).toHaveBeenCalledTimes(2);
    expect(ensureCustomer).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ existingCustomerId: null }),
    );
    expect(createCheckoutSession).toHaveBeenCalledTimes(2);
    expect(upsertSubscription).toHaveBeenCalledWith(
      expect.objectContaining({ externalCustomerId: "cus_live" }),
    );
  });

  it("does not loop when a second consecutive customer-missing error is thrown", async () => {
    const existing = subscription();
    const ensureCustomer = vi.fn(async () => "cus_live");
    const createCheckoutSession = vi.fn(async () => {
      throw new BillingCustomerNotFoundError("cus_live");
    });
    const { service } = makeService({
      subscription: existing,
      provider: { ensureCustomer, createCheckoutSession },
    });

    await expect(service.checkout(actor(), checkoutInput())).rejects.toBeInstanceOf(
      BillingCustomerNotFoundError,
    );
    expect(ensureCustomer).toHaveBeenCalledTimes(1);
    expect(createCheckoutSession).toHaveBeenCalledTimes(1);
  });
});

describe("BillingService.portal", () => {
  it("recreates and persists the customer when the portal reports the stored id missing", async () => {
    const existing = subscription();
    const ensureCustomer = vi.fn(async () => "cus_live");
    const createPortalSession = vi
      .fn()
      .mockRejectedValueOnce(new BillingCustomerNotFoundError("cus_stale"))
      .mockResolvedValueOnce({ url: "https://billing.test/portal" });
    const upsertSubscription = vi.fn(async (record: SubscriptionRecord) => record);
    const { service } = makeService({
      subscription: existing,
      store: { upsertSubscription },
      provider: { ensureCustomer, createPortalSession },
    });

    await expect(service.portal(actor(), "https://console.test/billing")).resolves.toEqual({
      url: "https://billing.test/portal",
    });
    expect(ensureCustomer).toHaveBeenCalledTimes(1);
    expect(ensureCustomer).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: "org_1",
        existingCustomerId: null,
        name: "Acme",
        email: "owner@example.test",
      }),
    );
    expect(upsertSubscription).toHaveBeenCalledWith(
      expect.objectContaining({ externalCustomerId: "cus_live" }),
    );
    expect(createPortalSession).toHaveBeenCalledTimes(2);
    expect(createPortalSession).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ customerId: "cus_live" }),
    );
  });

  it("does not loop when the replacement customer is also missing", async () => {
    const existing = subscription();
    const ensureCustomer = vi.fn(async () => "cus_live");
    const createPortalSession = vi.fn(async () => {
      throw new BillingCustomerNotFoundError("cus_stale");
    });
    const { service } = makeService({
      subscription: existing,
      provider: { ensureCustomer, createPortalSession },
    });

    await expect(service.portal(actor(), "https://console.test/billing")).rejects.toBeInstanceOf(
      BillingCustomerNotFoundError,
    );
    expect(ensureCustomer).toHaveBeenCalledTimes(1);
    expect(createPortalSession).toHaveBeenCalledTimes(2);
  });
});

function makeService(input: {
  subscription: SubscriptionRecord;
  provider?: Partial<BillingProvider>;
  store?: Partial<BillingStore>;
}): { service: BillingService } {
  const store: BillingStore = {
    findSubscription: vi.fn(async () => input.subscription),
    findSubscriptionByExternalId: vi.fn(async () => null),
    upsertSubscription: vi.fn(async (record) => record),
    listOverrides: vi.fn(async () => []),
    upsertOverride: vi.fn(async (record) => record),
    claimWebhookEvent: vi.fn(async () => true),
    releaseWebhookEvent: vi.fn(async () => undefined),
    ...input.store,
  };

  const provider = {
    configured: true,
    ensureCustomer: vi.fn(async () => "cus_1"),
    createCheckoutSession: vi.fn(async () => ({
      url: "https://checkout.test/cs_1",
      sessionId: "cs_1",
    })),
    updateSubscriptionPlan: vi.fn(async () => undefined),
    createPortalSession: vi.fn(async () => ({ url: "https://billing.test/portal" })),
    cancelSubscription: vi.fn(async () => undefined),
    resumeSubscription: vi.fn(async () => undefined),
    listInvoices: vi.fn(async () => []),
    parseWebhook: vi.fn(),
    ...input.provider,
  } as BillingProvider;

  const entitlements = {
    resolve: vi.fn(async () => ({
      plan: input.subscription.plan,
      effectivePlan: input.subscription.plan,
      status: input.subscription.status,
      writeAccess: true,
      limits: PLAN_LIMITS.starter,
      subscription: input.subscription,
    })),
    snapshot: vi.fn(async () => ({
      plan: input.subscription.plan,
      effectivePlan: input.subscription.plan,
      status: input.subscription.status,
      writeAccess: true,
      ...PLAN_LIMITS.starter,
    })),
    usage: vi.fn(async () => ({
      members: { used: 1, limit: PLAN_LIMITS.starter.members },
      processes: { used: 0, limit: PLAN_LIMITS.starter.processes },
      integrations: { used: 0, limit: PLAN_LIMITS.starter.integrations },
      eventsThisMonth: { used: 0, limit: PLAN_LIMITS.starter.eventsPerMonth },
      simulationsThisMonth: { used: 0, limit: PLAN_LIMITS.starter.simulationsPerMonth },
      periodStart: 0,
      periodEnd: 1,
    })),
  } as unknown as EntitlementsService;

  const accounts = {
    findOrganizationById: vi.fn(async () => ({
      id: "org_1",
      name: "Acme",
      slug: "acme",
      plan: "starter",
      region: "eu",
      createdAt: 1,
    })),
    updatePlan: vi.fn(async () => undefined),
  } as unknown as AccountRepository;

  const users = {
    findById: vi.fn(async () => owner()),
  } as unknown as UserRepository;

  const service = new BillingService(
    store,
    provider,
    accounts,
    users,
    { record: vi.fn(async () => undefined) } as unknown as AuditLog,
    { now: () => 1_700_000_000_000 } as Clock,
    { generate: (prefix) => `${prefix}_1` } as IdGenerator,
    entitlements,
    new AppConfigService({
      NODE_ENV: "test",
      PERSISTENCE_DRIVER: "memory",
      STREAM_DRIVER: "memory",
      STRIPE_SECRET_KEY: "sk_test_fake",
    }),
    { send: vi.fn(), configured: false, lastSent: () => null } as unknown as EmailSender,
  );

  return { service };
}

function subscription(overrides: Partial<SubscriptionRecord> = {}): SubscriptionRecord {
  return {
    id: "sub_1",
    organizationId: "org_1",
    plan: "starter",
    status: "active",
    billingProvider: "none",
    interval: "month",
    externalCustomerId: "cus_stale",
    externalSubscriptionId: null,
    currentPeriodStart: 1,
    currentPeriodEnd: 2,
    cancelAtPeriodEnd: false,
    trialEndsAt: null,
    lastStripeEventCreated: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function actor(): BillingActor {
  return {
    organizationId: "org_1",
    userId: "usr_1",
    ip: null,
    userAgent: null,
    requestId: "req_1",
  };
}

function owner(): UserRecord {
  return {
    id: "usr_1",
    email: "owner@example.test",
    name: "Owner",
    passwordHash: "hash",
    status: "active",
    mfaEnabled: false,
    avatarTone: 0,
    emailVerifiedAt: 1,
    lastActiveAt: 1,
    createdAt: 1,
  };
}

function checkoutInput() {
  return {
    plan: "starter" as const,
    interval: "month" as const,
    successUrl: "https://console.test/ok",
    cancelUrl: "https://console.test/cancel",
  };
}
