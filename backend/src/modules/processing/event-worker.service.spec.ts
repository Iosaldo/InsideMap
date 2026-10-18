import { describe, expect, it } from "vitest";

import { EventWorkerService } from "./event-worker.service";
import { AppConfigService } from "../../config/config.service";
import { MemoryEventStream } from "../../infrastructure/memory/memory.adapters";
import type { RetentionService } from "../entitlements/retention.service";
import type { ProcessingService } from "./processing.service";

/**
 * Worker failure handling.
 *
 * The interesting behaviour is not the happy path — it is what happens when a
 * message cannot be processed. A queue that retries forever is worse than one
 * that drops: one poison message blocks everything behind it.
 */

const MAX_DELIVERIES = 3;

function makeWorker(handle: () => Promise<unknown>) {
  const config = new AppConfigService({
    NODE_ENV: "test",
    PERSISTENCE_DRIVER: "memory",
    STREAM_DRIVER: "memory",
    EVENT_STREAM_MAX_DELIVERIES: String(MAX_DELIVERIES),
  });

  // Zero visibility timeout: an unacknowledged message is immediately available
  // again, so retries can be driven without waiting on wall-clock time.
  const stream = MemoryEventStream.withVisibilityTimeout(0);
  const processing = { handle } as unknown as ProcessingService;

  const retention = { sweep: async () => ({ organizations: 0, eventsDeleted: 0, signalsDeleted: 0 }) };
  return {
    worker: new EventWorkerService(processing, config, stream, retention as RetentionService),
    stream,
  };
}

describe("EventWorkerService", () => {
  it("acknowledges a message it processed", async () => {
    const { worker, stream } = makeWorker(async () => ({
      evaluated: true,
      signalsWritten: 1,
      signalsResolved: 0,
    }));

    await stream.publish({ organizationId: "org", eventId: "evt", scopeKey: "process:p" });

    const result = await worker.drainOnce(10, 0);

    expect(result.processed).toBe(1);
    expect(result.failed).toBe(0);
    expect(await stream.depth()).toBe(0);
  });

  it("retries a failing message and dead-letters it once the budget is spent", async () => {
    let attempts = 0;
    const { worker, stream } = makeWorker(async () => {
      attempts += 1;
      throw new Error("downstream unavailable");
    });

    await stream.publish({ organizationId: "org", eventId: "evt", scopeKey: "process:p" });

    // Deliveries 1 and 2 fail and are left unacknowledged for redelivery.
    for (let i = 0; i < MAX_DELIVERIES - 1; i += 1) {
      const result = await worker.drainOnce(10, 0);
      expect(result.failed).toBe(1);
      expect(result.deadLettered).toBe(0);
      expect(await stream.depth()).toBe(1);
    }

    // Delivery 3 exhausts the budget.
    const final = await worker.drainOnce(10, 0);
    expect(final.deadLettered).toBe(1);
    expect(attempts).toBe(MAX_DELIVERIES);

    // The message has left the main stream, so it can no longer block anything.
    expect(await stream.depth()).toBe(0);
    expect(await stream.deadLetterDepth()).toBe(1);

    // And the reason is retained, because someone has to be able to tell why.
    expect(stream.deadLetters()[0]?.reason).toContain("downstream unavailable");

    // Draining again finds nothing: it is not retried after being dead-lettered.
    const after = await worker.drainOnce(10, 0);
    expect(after.claimed).toBe(0);
  });

  it("keeps processing the rest of a batch when one message fails", async () => {
    const { worker, stream } = makeWorker(async () => {
      throw new Error("boom");
    });

    await stream.publish({ organizationId: "org", eventId: "a", scopeKey: "s" });
    await stream.publish({ organizationId: "org", eventId: "b", scopeKey: "s" });

    const result = await worker.drainOnce(10, 0);

    // Both are attempted; one bad message does not abandon the batch.
    expect(result.claimed).toBe(2);
    expect(result.failed).toBe(2);
  });
});
