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

describe("IntegrationsOAuthService.resubscribeIfAuthorized", () => {
  const actor = {
    actorUserId: "usr_1",
    origin: { ip: "127.0.0.1", userAgent: "test", requestId: "req" },
  };

  it("PATCHes the existing webhook events instead of minting a new hook", async () => {
    const syncSubscription = vi.fn();
    const subscribe = vi.fn();
    const connector: ConnectorProvider = {
      vendor: "github",
      label: "GitHub",
      authMode: "oauth",
      registersDeliveryUrl: true,
      syncSubscription,
      subscribe,
    };

    const oauth = serviceWith(
      connector,
      { read: async () => ({ accessToken: "gho_test" }) },
      githubRow,
    );

    await expect(oauth.resubscribeIfAuthorized("org", "int_github", actor)).resolves.toBeUndefined();
    expect(syncSubscription).toHaveBeenCalledWith({
      accessToken: "gho_test",
      resourceId: "acme/checkout",
      subscriptionId: "1",
    });
    expect(subscribe).not.toHaveBeenCalled();
  });

  it("falls through to a new subscribe when the stored hook is already gone", async () => {
    const { ConnectorError } = await import("./connectors/connector");
    const syncSubscription = vi.fn(async () => {
      throw new ConnectorError("not found", 404);
    });
    const subscribe = vi.fn(async () => ({ subscriptionId: "99" }));
    const update = vi.fn(async () => githubRow);
    const connector: ConnectorProvider = {
      vendor: "github",
      label: "GitHub",
      authMode: "oauth",
      registersDeliveryUrl: true,
      syncSubscription,
      subscribe,
    };

    const registry = new ConnectorRegistry([connector]);
    const oauth = new IntegrationsOAuthService(
      registry,
      { publicApiUrl: () => "https://api.example.test" } as never,
      { get: () => 24 } as never,
      { find: async () => githubRow, update } as never,
      {} as never,
      {
        read: async () => ({ accessToken: "gho_test" }),
        rotateWebhookSecret: async () => "prefix",
      } as never,
      {} as never,
      {} as never,
      { record: async () => undefined } as never,
      { now: () => Date.now() } as never,
      { generate: () => "id" } as never,
      {} as never,
      new CircuitBreaker(),
      {} as never,
    );

    await expect(oauth.resubscribeIfAuthorized("org", "int_github", actor)).resolves.toBeUndefined();
    expect(subscribe).toHaveBeenCalled();
    expect(update).toHaveBeenCalled();
  });
});
