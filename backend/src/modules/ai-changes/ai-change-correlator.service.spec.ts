import { describe, expect, it } from "vitest";

import { AiChangeCorrelatorService } from "./ai-change-correlator.service";
import {
  MemoryAiChangeRepository,
  MemoryApiKeyRepository,
  MemoryIntegrationRepository,
  MemorySignalRepository,
} from "../../infrastructure/memory/memory.adapters";
import { sequentialIds, makeEvent, ORG, T0 } from "../../../test/support/factories";
import type { SignalDispatcherService } from "../processing/signal-dispatcher.service";
import type { CanonicalEvent } from "../../domain/events/canonical-event";
import type { Signal } from "../../domain/signals/signal";

function github(overrides: Partial<CanonicalEvent>): CanonicalEvent {
  return makeEvent({
    source: "github",
    timestamp: T0,
    actorType: "ai_agent",
    actorLogin: "copilot-swe-agent[bot]",
    metadata: { repository: "acme/api", pr: { number: 7, merged: false, base: "main" } },
    payload: { repository: { full_name: "acme/api" } },
    ...overrides,
  });
}

describe("AiChangeCorrelatorService", () => {
  it("raises one signal for an AI merge without human review, and none when a human approved", async () => {
    const changes = new MemoryAiChangeRepository();
    const signals = new MemorySignalRepository();
    const integrations = new MemoryIntegrationRepository(new MemoryApiKeyRepository());
    integrations.seed({
      id: "int_gh",
      organizationId: ORG,
      name: "GitHub",
      vendor: "github",
      category: "development",
      state: "connected",
      description: null,
      externalId: "acme/api",
      apiKeyId: null,
      settings: { subscribedEvents: ["pull_request", "pull_request_review"] },
      connectedAt: T0,
      lastEventAt: null,
      disconnectedAt: null,
      mappedProcessIds: [],
      authType: "oauth",
      createdAt: T0,
    });
    const announced: string[] = [];
    const correlator = new AiChangeCorrelatorService(
      changes,
      signals,
      integrations,
      sequentialIds(),
      { now: () => T0 },
      { announce: async (items: Signal[]) => announced.push(...items.map((item) => item.fingerprint)) } as unknown as SignalDispatcherService,
    );

    await correlator.observe(github({ id: "e1", eventType: "pull_request.opened", idempotencyKey: "k1" }));
    await correlator.observe(
      github({
        id: "e2",
        eventType: "pull_request.closed",
        idempotencyKey: "k2",
        metadata: { repository: "acme/api", pr: { number: 7, merged: true, base: "main" } },
      }),
    );

    const open = await signals.list(ORG, { states: ["active"] }, 10);
    expect(open).toHaveLength(1);
    expect(open[0]?.detector).toBe("ai-unreviewed-merge");
    expect(announced).toHaveLength(1);

    const humanOrg = "org_human";
    integrations.seed({
      id: "int_gh_h",
      organizationId: humanOrg,
      name: "GitHub",
      vendor: "github",
      category: "development",
      state: "connected",
      description: null,
      externalId: "acme/api",
      apiKeyId: null,
      settings: { subscribedEvents: ["pull_request_review"] },
      connectedAt: T0,
      lastEventAt: null,
      disconnectedAt: null,
      mappedProcessIds: [],
      authType: "oauth",
      createdAt: T0,
    });
    const reviewed = new AiChangeCorrelatorService(
      changes,
      signals,
      integrations,
      sequentialIds(),
      { now: () => T0 },
      { announce: async () => undefined } as unknown as SignalDispatcherService,
    );
    const humanEvent = (overrides: Partial<CanonicalEvent>) =>
      github({ organizationId: humanOrg, ...overrides });
    await reviewed.observe(
      humanEvent({ id: "h1", eventType: "pull_request.opened", idempotencyKey: "h1" }),
    );
    await reviewed.observe(
      humanEvent({
        id: "h2",
        eventType: "pull_request_review.submitted",
        actorType: "human",
        actorLogin: "ada",
        idempotencyKey: "h2",
        metadata: {
          repository: "acme/api",
          pr: { number: 7 },
          review: { state: "approved", user: { login: "ada", type: "User" } },
        },
      }),
    );
    await reviewed.observe(
      humanEvent({
        id: "h3",
        eventType: "pull_request.closed",
        idempotencyKey: "h3",
        metadata: { repository: "acme/api", pr: { number: 7, merged: true, base: "main" } },
      }),
    );
    const humanSignals = await signals.list(humanOrg, { states: ["active"] }, 10);
    expect(humanSignals).toHaveLength(0);
  });
});
