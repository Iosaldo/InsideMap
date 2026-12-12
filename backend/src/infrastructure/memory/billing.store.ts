import { Injectable } from "@nestjs/common";

import type { Plan, SubscriptionStatus } from "../../domain/accounts/account";
import type {
  BillingStore,
  EntitlementOverrideRecord,
  SubscriptionRecord,
} from "../../ports";

@Injectable()
export class MemoryBillingStore implements BillingStore {
  private readonly byOrg = new Map<string, SubscriptionRecord>();
  private readonly byExternal = new Map<string, string>();
  private readonly overrides = new Map<string, EntitlementOverrideRecord[]>();
  private readonly webhooks = new Set<string>();

  async findSubscription(organizationId: string): Promise<SubscriptionRecord | null> {
    return this.byOrg.get(organizationId) ?? null;
  }

  async findSubscriptionByExternalId(
    externalSubscriptionId: string,
  ): Promise<SubscriptionRecord | null> {
    const organizationId = this.byExternal.get(externalSubscriptionId);
    if (!organizationId) return null;
    return this.byOrg.get(organizationId) ?? null;
  }

  async upsertSubscription(record: SubscriptionRecord): Promise<SubscriptionRecord> {
    const existing = this.byOrg.get(record.organizationId);
    if (existing?.externalSubscriptionId) this.byExternal.delete(existing.externalSubscriptionId);
    this.byOrg.set(record.organizationId, record);
    if (record.externalSubscriptionId) {
      this.byExternal.set(record.externalSubscriptionId, record.organizationId);
    }
    return record;
  }

  async listOverrides(organizationId: string): Promise<EntitlementOverrideRecord[]> {
    return [...(this.overrides.get(organizationId) ?? [])];
  }

  async upsertOverride(record: EntitlementOverrideRecord): Promise<EntitlementOverrideRecord> {
    const current = this.overrides.get(record.organizationId) ?? [];
    const next = current.filter((row) => row.key !== record.key);
    next.push(record);
    this.overrides.set(record.organizationId, next);
    return record;
  }

  async claimWebhookEvent(id: string, _type: string): Promise<boolean> {
    if (this.webhooks.has(id)) return false;
    this.webhooks.add(id);
    return true;
  }

  async releaseWebhookEvent(id: string): Promise<void> {
    this.webhooks.delete(id);
  }
}

export function memorySubscription(input: {
  id: string;
  organizationId: string;
  plan: Plan;
  status?: SubscriptionStatus;
}): SubscriptionRecord {
  const now = Date.now();
  return {
    id: input.id,
    organizationId: input.organizationId,
    plan: input.plan,
    status: input.status ?? "active",
    billingProvider: input.plan === "enterprise" ? "contract" : "none",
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
  };
}
