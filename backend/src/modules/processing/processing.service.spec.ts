import { describe, expect, it, vi } from "vitest";

import { ProcessingService } from "./processing.service";
import type { DetectionEngine } from "../../domain/detection/engine";
import {
  MemoryBaselineStore,
  MemoryConditionStore,
  MemoryEventRepository,
  MemorySignalRepository,
} from "../../infrastructure/memory/memory.adapters";
import type { ProcessConfigRepository } from "../../ports";
import type { SignalDispatcherService } from "./signal-dispatcher.service";
import { makeEvent, ORG, T0 } from "../../../test/support/factories";

/**
 * Idempotency of `handle`: two consumers, or a redelivery of an already
 * processed event, must not evaluate the window twice.
 */

function makeProcessing() {
  const events = new MemoryEventRepository();
  const evaluate = vi.fn(() => ({
    signals: [],
    resolvedSignals: [],
    baselines: [],
    conditions: [],
    clearedFingerprints: [],
  }));
  const engine = { detectorNames: [], evaluate } as unknown as DetectionEngine;
  const processing = new ProcessingService(
    engine,
    events,
    new MemorySignalRepository(),
    new MemoryBaselineStore(),
    new MemoryConditionStore(),
    { findByScopeKey: async () => null } as unknown as ProcessConfigRepository,
    { now: () => T0 },
    { announce: async () => undefined } as unknown as SignalDispatcherService,
  );
  return { processing, events, evaluate };
}

const message = {
  organizationId: ORG,
  eventId: "evt_1",
  scopeKey: "process:proc_checkout",
};

describe("ProcessingService.handle idempotency", () => {
  it("evaluates a pending event once when two consumers race", async () => {
    const { processing, events, evaluate } = makeProcessing();
    await events.insertIfAbsent(
      makeEvent({
        id: "evt_1",
        processingStatus: "pending",
        timestamp: T0,
        receivedAt: T0,
        idempotencyKey: "k-race",
      }),
    );

    await Promise.all([processing.handle(message), processing.handle(message)]);

    expect(evaluate).toHaveBeenCalledTimes(1);
    expect((await events.findById(ORG, "evt_1"))?.processingStatus).toBe("processed");
  });

  it("skips a redelivery of an already processed event", async () => {
    const { processing, events, evaluate } = makeProcessing();
    await events.insertIfAbsent(
      makeEvent({
        id: "evt_1",
        processingStatus: "pending",
        timestamp: T0,
        receivedAt: T0,
        idempotencyKey: "k-redeliver",
      }),
    );

    await processing.handle(message);
    expect(evaluate).toHaveBeenCalledTimes(1);
    evaluate.mockClear();

    await processing.handle(message, 2);
    expect(evaluate).not.toHaveBeenCalled();
    expect((await events.findById(ORG, "evt_1"))?.processingStatus).toBe("processed");
  });

  it("does not claim a first delivery whose status is already processing", async () => {
    const { processing, events, evaluate } = makeProcessing();
    await events.insertIfAbsent(
      makeEvent({
        id: "evt_1",
        processingStatus: "processing",
        timestamp: T0,
        receivedAt: T0,
        idempotencyKey: "k-held",
      }),
    );

    await processing.handle(message, 1);
    expect(evaluate).not.toHaveBeenCalled();
    expect((await events.findById(ORG, "evt_1"))?.processingStatus).toBe("processing");
  });

  it("reclaims a failed event on redelivery", async () => {
    const { processing, events, evaluate } = makeProcessing();
    await events.insertIfAbsent(
      makeEvent({
        id: "evt_1",
        processingStatus: "failed",
        timestamp: T0,
        receivedAt: T0,
        idempotencyKey: "k-retry",
      }),
    );

    await processing.handle(message, 2);
    expect(evaluate).toHaveBeenCalledTimes(1);
    expect((await events.findById(ORG, "evt_1"))?.processingStatus).toBe("processed");
  });
});
