import { describe, expect, it, vi } from "vitest";

import { CircuitBreaker } from "../../infrastructure/resilience/circuit-breaker";
import { ConnectorRegistry } from "./connectors/connector.registry";
import type { ConnectorProvider } from "./connectors/connector";
import { IntegrationsOAuthService } from "./integrations-oauth.service";
import type { IntegrationRecord } from "../../ports";

function serviceWith(
  connector: ConnectorProvider,
  credentials: { read: (id: string) => Promise<unknown> },
  integration: IntegrationRecord,
): IntegrationsOAuthService {
  const registry = new ConnectorRegistry([connector]);
  return new IntegrationsOAuthService(
    registry,
    {} as never,
    {} as never,
    { find: async () => integration } as never,
    {} as never,
    credentials as never,
    {} as never,
    {} as never,
    {} as never,
    { now: () => Date.now() } as never,
    {} as never,
    {} as never,
    new CircuitBreaker(),
    {} as never,
  );
}

const githubRow: IntegrationRecord = {
  id: "int_github",
  organizationId: "org",
  name: "GitHub",
  vendor: "github",
  category: "development",
  state: "connected",
  authType: "oauth",
  description: "",
  externalId: "acme/checkout",
  apiKeyId: "key",
  settings: { subscriptionId: "1" },
  connectedAt: 1,
  lastEventAt: null,
  disconnectedAt: null,
  mappedProcessIds: [],
  createdAt: 1,
};

describe("IntegrationsOAuthService.unsubscribeIfAuthorized", () => {
  it("does not block disconnect when the stored token cannot be decrypted", async () => {
    const unsubscribe = vi.fn();
    const connector: ConnectorProvider = {
      vendor: "github",
      label: "GitHub",
      authMode: "oauth",
      registersDeliveryUrl: true,
      unsubscribe,
    };

    const oauth = serviceWith(
      connector,
      {
        read: async () => {
          throw new Error("Unsupported state or unable to authenticate data");
        },
      },
      githubRow,
    );

    await expect(oauth.unsubscribeIfAuthorized("org", "int_github")).resolves.toBeUndefined();
    expect(unsubscribe).not.toHaveBeenCalled();
  });
});
