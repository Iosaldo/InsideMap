import { describe, expect, it } from "vitest";

import { ConnectorLifecycleService } from "./connector-lifecycle.service";
import { ConnectorRegistry } from "./connectors/connector.registry";
import type { ConnectorProvider } from "./connectors/connector";
import { IngestionService } from "../ingestion/ingestion.service";
import { CircuitBreaker } from "../../infrastructure/resilience/circuit-breaker";
import { SourceAdapterRegistry } from "../../domain/events/adapters/source-adapter";
import { GenericWebhookAdapter } from "../../domain/events/adapters/generic.adapter";
import { MemoryEventRepository } from "../../infrastructure/memory/memory.adapters";
import { MemoryEventStream } from "../../infrastructure/memory/memory.adapters";
import { MemoryIntegrationRepository } from "../../infrastructure/memory/memory.adapters";
import { MemoryIntegrationCredentialRepository } from "../../infrastructure/memory/memory.adapters";
import { MemoryIntegrationResourceRepository } from "../../infrastructure/memory/memory.adapters";
import { MemoryIntegrationSyncRepository } from "../../infrastructure/memory/memory.adapters";
import { MemoryApiKeyRepository } from "../../infrastructure/memory/memory.adapters";
import { UlidGenerator, SystemClock } from "../../infrastructure/identity";
import { MemoryAuditLog } from "../../infrastructure/memory/memory.adapters";
import { AppConfigService } from "../../config/config.service";

function pollingConnector(): ConnectorProvider {
  return {
    vendor: "generic",
    label: "Generic",
    authMode: "webhook_handover",
    poll: async (_connection, cursor) => ({
      events:
        cursor === "done"
          ? []
          : [
              {
                source: "generic",
                sourceEventId: "poll_1",
                eventType: "record.changed",
                timestamp: Date.now(),
                entityType: "row",
                entityId: "1",
              },
            ],
      cursor: "done",
    }),
  };
}

describe("ConnectorLifecycleService", () => {
  it("refuses sync on a connector that only receives webhooks", async () => {
    const { lifecycle, organizationId, integrationId } = await setup(false);

    await expect(
      lifecycle.enqueueSync(
        organizationId,
        integrationId,
        "initial",
        { ip: null, userAgent: null, requestId: null },
        "usr_actor",
      ),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("polls a connector and ingests through the vendor adapter", async () => {
    const { lifecycle, events, syncs, organizationId, integrationId } = await setup(true);

    const result = await lifecycle.tick();
    expect(result.polls).toBe(1);

    const page = await events.list({ organizationId, limit: 10 });
    expect(page.items.length).toBeGreaterThanOrEqual(1);
    expect(page.items[0]?.source).toBe("generic");
    expect((await syncs.list(organizationId, integrationId)).length).toBe(1);

    await lifecycle.tick();
    expect((await syncs.list(organizationId, integrationId)).length).toBe(1);
  });
});

async function setup(withPoll: boolean) {
  const apiKeys = new MemoryApiKeyRepository();
  const integrations = new MemoryIntegrationRepository(apiKeys);
  const credentials = new MemoryIntegrationCredentialRepository(integrations, apiKeys);
  const resources = new MemoryIntegrationResourceRepository();
  const syncs = new MemoryIntegrationSyncRepository();
  const events = new MemoryEventRepository();
  const stream = new MemoryEventStream();
  const audit = new MemoryAuditLog();
  const clock = new SystemClock();
  const ids = new UlidGenerator();
  const config = new AppConfigService({
    NODE_ENV: "test",
    PERSISTENCE_DRIVER: "memory",
    STREAM_DRIVER: "memory",
  });
  const adapters = new SourceAdapterRegistry([new GenericWebhookAdapter()]);
  const ingestion = new IngestionService(
    adapters,
    config,
    events,
    stream,
    ids,
    clock,
    integrations,
    resources,
  );
  const registry = new ConnectorRegistry(withPoll ? [pollingConnector()] : []);
  const lifecycle = new ConnectorLifecycleService(
    registry,
    ingestion,
    config,
    new CircuitBreaker(),
    integrations,
    credentials,
    resources,
    syncs,
    audit,
    clock,
    ids,
  );

  const organizationId = "org_test";
  const integrationId = "int_poll";
  integrations.seed({
    id: integrationId,
    organizationId,
    name: "Generic",
    vendor: "generic",
    category: "cloud",
    state: "connected",
    authType: "webhook_handover",
    description: "",
    externalId: null,
    apiKeyId: null,
    settings: {},
    connectedAt: Date.now(),
    lastEventAt: null,
    disconnectedAt: null,
    mappedProcessIds: [],
    createdAt: Date.now(),
  });

  return { lifecycle, events, syncs, organizationId, integrationId };
}
