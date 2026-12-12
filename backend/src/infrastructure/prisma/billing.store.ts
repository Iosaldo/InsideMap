import { Injectable } from "@nestjs/common";
import type { BillingProvider as DbBillingProvider, BillingInterval as DbInterval, Plan as DbPlan, SubscriptionStatus as DbStatus } from "@prisma/client";

import type { Plan } from "../../domain/accounts/account";
import type {
  BillingStore,
  EntitlementOverrideRecord,
  SubscriptionRecord,
  SubscriptionStatusPort,
} from "../../ports";
import { runWithRls } from "./rls-context";
import { PrismaService } from "./prisma.service";

const PLAN_TO_DB: Record<Plan, DbPlan> = {
  free: "FREE",
  starter: "STARTER",
  growth: "GROWTH",
  business: "BUSINESS",
  enterprise: "ENTERPRISE",
};

const PLAN_FROM_DB: Record<string, Plan> = {
  FREE: "free",
  STARTER: "starter",
  GROWTH: "growth",
  BUSINESS: "business",
  ENTERPRISE: "enterprise",
};

const STATUS_TO_DB: Record<SubscriptionStatusPort, DbStatus> = {
  trialing: "TRIALING",
  active: "ACTIVE",
  past_due: "PAST_DUE",
  canceled: "CANCELED",
  incomplete: "INCOMPLETE",
  incomplete_expired: "INCOMPLETE_EXPIRED",
  unpaid: "UNPAID",
};

const STATUS_FROM_DB: Record<string, SubscriptionStatusPort> = {
  TRIALING: "trialing",
  ACTIVE: "active",
  PAST_DUE: "past_due",
  CANCELED: "canceled",
  INCOMPLETE: "incomplete",
  INCOMPLETE_EXPIRED: "incomplete_expired",
  UNPAID: "unpaid",
};

const PROVIDER_TO_DB: Record<SubscriptionRecord["billingProvider"], DbBillingProvider> = {
  none: "NONE",
  stripe: "STRIPE",
  contract: "CONTRACT",
};

const PROVIDER_FROM_DB: Record<string, SubscriptionRecord["billingProvider"]> = {
  NONE: "none",
  STRIPE: "stripe",
  CONTRACT: "contract",
};

const INTERVAL_TO_DB: Record<SubscriptionRecord["interval"], DbInterval> = {
  month: "MONTH",
  year: "YEAR",
};

const INTERVAL_FROM_DB: Record<string, SubscriptionRecord["interval"]> = {
  MONTH: "month",
  YEAR: "year",
};

@Injectable()
export class PrismaBillingStore implements BillingStore {
  constructor(private readonly prisma: PrismaService) {}

  async findSubscription(organizationId: string): Promise<SubscriptionRecord | null> {
    const row = await this.prisma.subscription.findUnique({ where: { organizationId } });
    return row ? fromRow(row) : null;
  }

  async findSubscriptionByExternalId(
    externalSubscriptionId: string,
  ): Promise<SubscriptionRecord | null> {
    // Stripe names the subscription, not the organization. The row carries the tenant.
    const row = await runWithRls({ bypass: true }, () =>
      this.prisma.subscription.findUnique({ where: { externalSubscriptionId } }),
    );
    return row ? fromRow(row) : null;
  }

  async upsertSubscription(record: SubscriptionRecord): Promise<SubscriptionRecord> {
    const data = {
      plan: PLAN_TO_DB[record.plan],
      status: STATUS_TO_DB[record.status],
      billingProvider: PROVIDER_TO_DB[record.billingProvider],
      interval: INTERVAL_TO_DB[record.interval],
      externalCustomerId: record.externalCustomerId,
      externalSubscriptionId: record.externalSubscriptionId,
      currentPeriodStart: record.currentPeriodStart ? new Date(record.currentPeriodStart) : null,
      currentPeriodEnd: record.currentPeriodEnd ? new Date(record.currentPeriodEnd) : null,
      cancelAtPeriodEnd: record.cancelAtPeriodEnd,
      trialEndsAt: record.trialEndsAt ? new Date(record.trialEndsAt) : null,
      lastStripeEventCreated: record.lastStripeEventCreated,
      updatedAt: new Date(record.updatedAt),
    };

    const row = await this.prisma.subscription.upsert({
      where: { organizationId: record.organizationId },
      create: {
        id: record.id,
        organizationId: record.organizationId,
        createdAt: new Date(record.createdAt),
        ...data,
      },
      update: data,
    });
    return fromRow(row);
  }

  async listOverrides(organizationId: string): Promise<EntitlementOverrideRecord[]> {
    const rows = await this.prisma.entitlementOverride.findMany({ where: { organizationId } });
    return rows.map((row) => ({
      id: row.id,
      organizationId: row.organizationId,
      key: row.key,
      numberValue: row.numberValue === null ? null : Number(row.numberValue),
      boolValue: row.boolValue,
    }));
  }

  async upsertOverride(record: EntitlementOverrideRecord): Promise<EntitlementOverrideRecord> {
    const row = await this.prisma.entitlementOverride.upsert({
      where: {
        organizationId_key: { organizationId: record.organizationId, key: record.key },
      },
      create: {
        id: record.id,
        organizationId: record.organizationId,
        key: record.key,
        numberValue: record.numberValue === null ? null : BigInt(record.numberValue),
        boolValue: record.boolValue,
      },
      update: {
        numberValue: record.numberValue === null ? null : BigInt(record.numberValue),
        boolValue: record.boolValue,
      },
    });
    return {
      id: row.id,
      organizationId: row.organizationId,
      key: row.key,
      numberValue: row.numberValue === null ? null : Number(row.numberValue),
      boolValue: row.boolValue,
    };
  }

  async claimWebhookEvent(id: string, type: string): Promise<boolean> {
    try {
      await this.prisma.billingWebhookEvent.create({ data: { id, type } });
      return true;
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
        return false;
      }
      throw error;
    }
  }

  async releaseWebhookEvent(id: string): Promise<void> {
    await this.prisma.billingWebhookEvent.deleteMany({ where: { id } });
  }
}

function fromRow(row: {
  id: string;
  organizationId: string;
  plan: DbPlan;
  status: DbStatus;
  billingProvider: DbBillingProvider;
  interval: DbInterval;
  externalCustomerId: string | null;
  externalSubscriptionId: string | null;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  trialEndsAt: Date | null;
  lastStripeEventCreated: number | null;
  createdAt: Date;
  updatedAt: Date;
}): SubscriptionRecord {
  return {
    id: row.id,
    organizationId: row.organizationId,
    plan: PLAN_FROM_DB[row.plan] ?? "free",
    status: STATUS_FROM_DB[row.status] ?? "active",
    billingProvider: PROVIDER_FROM_DB[row.billingProvider] ?? "none",
    interval: INTERVAL_FROM_DB[row.interval] ?? "month",
    externalCustomerId: row.externalCustomerId,
    externalSubscriptionId: row.externalSubscriptionId,
    currentPeriodStart: row.currentPeriodStart?.getTime() ?? null,
    currentPeriodEnd: row.currentPeriodEnd?.getTime() ?? null,
    cancelAtPeriodEnd: row.cancelAtPeriodEnd,
    trialEndsAt: row.trialEndsAt?.getTime() ?? null,
    lastStripeEventCreated: row.lastStripeEventCreated,
    createdAt: row.createdAt.getTime(),
    updatedAt: row.updatedAt.getTime(),
  };
}
