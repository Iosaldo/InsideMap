import { describe, expect, it } from "vitest";

import { IntegrationsService } from "./integrations.service";
import { MemoryEventRepository } from "../../infrastructure/memory/memory.adapters";
import { MemoryIntegrationRepository } from "../../infrastructure/memory/memory.adapters";
import { MemoryApiKeyRepository } from "../../infrastructure/memory/memory.adapters";
import { makeEvent } from "../../../test/support/factories";
import type { ApiKeyService } from "../auth/api-key.service";
import type { AppConfigService } from "../../config/config.service";
import type { SourceAdapterRegistry } from "../../domain/events/adapters/source-adapter";
import type { ConnectorRegistry } from "./connectors/connector.registry";
import type { ConnectorLifecycleService } from "./connector-lifecycle.service";
import type { EntitlementsService } from "../entitlements/entitlements.service";
import type {
  AuditLog,
  Clock,
  IdGenerator,
  IntegrationCredentialRepository,
  IntegrationRecord,
  IntegrationResourceRepository,
  IntegrationSyncRepository,
} from "../../ports";

const NOW = 1_772_000_000_000;
const ORG = "org_test";

function integration(overrides: Partial<IntegrationRecord> = {}): IntegrationRecord {
  return {
    id: "int_stripe",
    organizationId: ORG,
    name: "Stripe",
    vendor: "stripe",
    category: "payments",
    state: "connected",
    authType: "webhook_handover",
    description: "Payments",
    externalId: null,
    apiKeyId: "key_1",
    settings: {},
    connectedAt: NOW - 60_000,
    lastEventAt: NOW,
    disconnectedAt: null,
    mappedProcessIds: [],
    createdAt: NOW - 60_000,
    ...overrides,
  };
}

function serviceWith(events: MemoryEventRepository, integrations: MemoryIntegrationRepository) {
  return new IntegrationsService(
    integrations,
    events,
    { record: async () => undefined } as unknown as AuditLog,
    { now: () => NOW } as Clock,
    { generate: (prefix) => `${prefix}_1` } as IdGenerator,
    {} as ApiKeyService,
    {} as AppConfigService,
    {} as SourceAdapterRegistry,
    {} as ConnectorRegistry,
    {
      capabilities: () => ({ sync: false }),
      probe: async () => null,
    } as unknown as ConnectorLifecycleService,
    {} as EntitlementsService,
    { latestSucceeded: async () => null } as unknown as IntegrationSyncRepository,
    {} as IntegrationCredentialRepository,
    {} as IntegrationResourceRepository,
  );
}

describe("IntegrationsService.toView / healthOf", () => {
  it("gives normal health and a 0% error rate for a business failure", async () => {
    const events = new MemoryEventRepository();
    const integrations = new MemoryIntegrationRepository(new MemoryApiKeyRepository());
    integrations.seed(integration());

    await events.insertIfAbsent(
      makeEvent({
        id: "evt_invoice_failed",
        organizationId: ORG,
        source: "stripe",
        eventType: "invoice.payment_failed",
        sourceEventId: "evt_1",
        idempotencyKey: "key_1",
        timestamp: NOW - 1_000,
        receivedAt: NOW - 500,
        outcome: "failure",
        processingStatus: "processed",
      }),
    );

    const view = await serviceWith(events, integrations).find(ORG, "int_stripe");

    expect(view.health).toBe("normal");
    expect(view.errorRatePct).toBe(0);
    expect(view.businessFailures24h).toBe(1);
    expect(view.eventsProcessed24h).toBe(1);
  });

  it("gives critical health when a delivery failed during processing", async () => {
    const events = new MemoryEventRepository();
    const integrations = new MemoryIntegrationRepository(new MemoryApiKeyRepository());
    integrations.seed(integration());

    await events.insertIfAbsent(
      makeEvent({
        id: "evt_poison",
        organizationId: ORG,
        source: "stripe",
        sourceEventId: "evt_2",
        idempotencyKey: "key_2",
        timestamp: NOW - 1_000,
        receivedAt: NOW - 500,
        outcome: "success",
        processingStatus: "failed",
      }),
    );

    const view = await serviceWith(events, integrations).find(ORG, "int_stripe");

    expect(view.health).toBe("critical");
    expect(view.errorRatePct).toBe(100);
    expect(view.businessFailures24h).toBe(0);
  });
});
