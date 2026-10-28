import { describe, expect, it, vi } from "vitest";

import { EventWorkerService } from "./event-worker.service";
import { AppConfigService } from "../../config/config.service";
import {
  MemoryEventRepository,
  MemoryEventStream,
} from "../../infrastructure/memory/memory.adapters";
import { currentRls } from "../../infrastructure/prisma/rls-context";
import type { RetentionService } from "../entitlements/retention.service";
import type { ProcessingService } from "./processing.service";
import type { EventQueuedMessage } from "../ingestion/ingestion.service";
import { makeEvent, ORG, T0 } from "../../../test/support/factories";

/**
 * Worker failure handling, the embedded-worker flag, graceful shutdown, and
 * reconciliation of stale PEL claims plus DB rows missing from the stream.
 */

const MAX_DELIVERIES = 3;

function makeWorker(
  handle: (message: EventQueuedMessage, deliveryCount?: number) => Promise<unknown>,
  options: {
    env?: Record<string, string>;
    stream?: MemoryEventStream;
    events?: MemoryEventRepository;
  } = {},
) {
  const config = new AppConfigService({
    NODE_ENV: "test",
    PERSISTENCE_DRIVER: "memory",
    STREAM_DRIVER: "memory",
    EVENT_STREAM_MAX_DELIVERIES: String(MAX_DELIVERIES),
    EVENT_WORKER_RECONCILE_INTERVAL_MS: "3600000",
    EVENT_WORKER_STALE_PENDING_MS: "60000",
    EVENT_WORKER_RECONCILE_BATCH: "2",
    EVENT_STREAM_BATCH_SIZE: "4",
    EVENT_STREAM_CONCURRENCY: "1",
    EVENT_STREAM_BLOCK_MS: "0",
    ...options.env,
  });

  const stream = options.stream ?? MemoryEventStream.withVisibilityTimeout(0);
  const events = options.events ?? new MemoryEventRepository();
  const processing = { handle } as unknown as ProcessingService;
  const retention = {
    sweep: async () => ({ organizations: 0, eventsDeleted: 0, signalsDeleted: 0 }),
  };

  return {
    worker: new EventWorkerService(
      processing,
      config,
      stream,
      retention as RetentionService,
      events,
    ),
    stream,
    events,
    config,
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

    for (let i = 0; i < MAX_DELIVERIES - 1; i += 1) {
      const result = await worker.drainOnce(10, 0);
      expect(result.failed).toBe(1);
      expect(result.deadLettered).toBe(0);
      expect(await stream.depth()).toBe(1);
    }

    const final = await worker.drainOnce(10, 0);
    expect(final.deadLettered).toBe(1);
    expect(attempts).toBe(MAX_DELIVERIES);

    expect(await stream.depth()).toBe(0);
    expect(await stream.deadLetterDepth()).toBe(1);
    expect(stream.deadLetters()[0]?.reason).toContain("downstream unavailable");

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

    expect(result.claimed).toBe(2);
    expect(result.failed).toBe(2);
  });

  it("sets app.organization_id per event and never rls_bypass", async () => {
    const seen: Array<{ organizationId: string; bypass: boolean; userId: string }> = [];
    const { worker, stream } = makeWorker(async () => {
      const scope = currentRls();
      seen.push({
        organizationId: scope.organizationId,
        bypass: scope.bypass,
        userId: scope.userId,
      });
    });

    await stream.publish({ organizationId: "org_a", eventId: "evt_a", scopeKey: "s" });
    await stream.publish({ organizationId: "org_b", eventId: "evt_b", scopeKey: "s" });

    const result = await worker.drainOnce(10, 0);

    expect(result.processed).toBe(2);
    expect(seen).toEqual([
      { organizationId: "org_a", bypass: false, userId: "" },
      { organizationId: "org_b", bypass: false, userId: "" },
    ]);
  });
});

describe("EventWorkerService embedded flag", () => {
  it("does not start the loop when EMBEDDED_WORKER is false", async () => {
    const consume = vi.fn(async () => []);
    const { worker, stream } = makeWorker(async () => undefined);
    stream.consume = consume;

    await worker.onApplicationBootstrap();

    expect(worker.isRunning).toBe(false);
    expect(consume).not.toHaveBeenCalled();
  });

  it("starts the loop when EMBEDDED_WORKER is true and stops it on destroy", async () => {
    const { worker } = makeWorker(async () => undefined, {
      env: { EMBEDDED_WORKER: "true" },
    });

    await worker.onApplicationBootstrap();
    expect(worker.isRunning).toBe(true);

    await worker.onModuleDestroy();
    expect(worker.isRunning).toBe(false);
  });
});

describe("EventWorkerService graceful shutdown", () => {
  it("finishes the in-flight item and does not start the next one", async () => {
    let started = 0;
    let resolveCurrent: (() => void) | undefined;
    const { worker, stream } = makeWorker(async () => {
      started += 1;
      await new Promise<void>((resolve) => {
        resolveCurrent = resolve;
      });
    });

    await stream.publish({ organizationId: "org", eventId: "first", scopeKey: "s" });
    await stream.publish({ organizationId: "org", eventId: "second", scopeKey: "s" });

    const running = worker.run();
    await vi.waitFor(() => {
      expect(started).toBe(1);
    });

    const stopping = worker.onModuleDestroy();
    expect(started).toBe(1);
    resolveCurrent?.();
    await stopping;
    await running;

    expect(started).toBe(1);
    expect(worker.isRunning).toBe(false);
    expect(await stream.depth()).toBe(1);
  });
});

describe("EventWorkerService two consumers", () => {
  it("does not double-process when two workers drain the same message", async () => {
    const seen: string[] = [];
    const claimed = new Set<string>();
    const handle = async (message: EventQueuedMessage) => {
      if (claimed.has(message.eventId)) return;
      claimed.add(message.eventId);
      seen.push(message.eventId);
    };

    const stream = MemoryEventStream.withVisibilityTimeout(0);
    const { worker: alice } = makeWorker(handle, { stream });
    const { worker: bob } = makeWorker(handle, { stream });

    await stream.publish({ organizationId: "org", eventId: "evt-shared", scopeKey: "s" });

    await Promise.all([alice.drainOnce(8, 0), bob.drainOnce(8, 0)]);

    expect(seen).toEqual(["evt-shared"]);
  });
});

describe("EventWorkerService reconciliation", () => {
  it("reclaims a stale stream claim and re-enqueues missing DB pending rows, bounded", async () => {
    const handled: string[] = [];
    const events = new MemoryEventRepository();
    const stream = MemoryEventStream.withVisibilityTimeout(0);
    const { worker } = makeWorker(
      async (message) => {
        handled.push(message.eventId);
        const stored = await events.findById(ORG, message.eventId);
        if (stored) await events.markProcessingStatus(ORG, message.eventId, "processed");
      },
      {
        events,
        stream,
        env: {
          EVENT_WORKER_STALE_PENDING_MS: "60",
          EVENT_WORKER_RECONCILE_BATCH: "2",
        },
      },
    );

    await stream.publish({ organizationId: ORG, eventId: "evt-claimed", scopeKey: "process:p" });
    const first = await stream.consume(8, 0);
    expect(first).toHaveLength(1);
    // Crash: no ack. Visibility timeout is 0, so the next drain reclaims it.

    const now = T0 + 5 * 60_000;
    await events.insertIfAbsent(
      makeEvent({
        id: "evt-missing",
        processingStatus: "pending",
        receivedAt: now - 120_000,
        timestamp: now - 120_000,
        idempotencyKey: "missing",
        sourceEventId: "src-missing",
      }),
    );
    await events.insertIfAbsent(
      makeEvent({
        id: "evt-fresh",
        processingStatus: "pending",
        receivedAt: now - 10,
        timestamp: now - 10,
        idempotencyKey: "fresh",
        sourceEventId: "src-fresh",
      }),
    );
    await events.insertIfAbsent(
      makeEvent({
        id: "evt-queued",
        processingStatus: "pending",
        receivedAt: now - 120_000,
        timestamp: now - 120_000,
        idempotencyKey: "queued",
        sourceEventId: "src-queued",
      }),
    );
    await stream.publish({ organizationId: ORG, eventId: "evt-queued", scopeKey: "process:proc_checkout" });
    await events.insertIfAbsent(
      makeEvent({
        id: "evt-extra",
        processingStatus: "pending",
        receivedAt: now - 180_000,
        timestamp: now - 180_000,
        idempotencyKey: "extra",
        sourceEventId: "src-extra",
      }),
    );

    const result = await worker.reconcile(now);

    expect(handled).toContain("evt-claimed");
    expect(result.reclaimed).toBeGreaterThanOrEqual(1);
    expect(result.reenqueued).toBe(2);
    expect(result.examined).toBe(2);

    const queued = await stream.queuedEventIds(32);
    expect(queued.has("evt-missing")).toBe(true);
    expect(queued.has("evt-extra")).toBe(true);
    expect(queued.has("evt-fresh")).toBe(false);

    const again = await worker.reconcile(now);
    expect(again.reenqueued).toBe(0);
  });
});
