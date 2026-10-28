import { randomBytes } from "node:crypto";

import Redis from "ioredis";
import { afterEach, describe, expect, it } from "vitest";

import { AppConfigService } from "../../config/config.service";
import { EventWorkerService } from "../../modules/processing/event-worker.service";
import type { RetentionService } from "../../modules/entitlements/retention.service";
import type { ProcessingService } from "../../modules/processing/processing.service";
import { MemoryEventRepository } from "../memory/memory.adapters";
import { RedisEventStream } from "./redis-event-stream";

/**
 * Redis stream semantics that the in-memory adapter already had and this one
 * did not: reclaim of idle PEL entries, and a delivery count that actually
 * names the message being processed.
 *
 * Skipped when `REDIS_URL` is unset so `npm test` stays infrastructure-free.
 * CI sets the variable against a Redis 7 service.
 */

const redisUrl = process.env.REDIS_URL;

describe.skipIf(!redisUrl)("RedisEventStream", () => {
  const streams: RedisEventStream[] = [];
  const keys: string[] = [];

  afterEach(async () => {
    for (const stream of streams) await stream.onModuleDestroy();
    streams.length = 0;

    if (keys.length > 0 && redisUrl) {
      const admin = new Redis(redisUrl, { maxRetriesPerRequest: 1, lazyConnect: true });
      await admin.connect();
      await admin.del(...keys);
      admin.disconnect();
      keys.length = 0;
    }
  });

  function config(streamKey: string, consumer: string) {
    if (!keys.includes(streamKey)) keys.push(streamKey, `${streamKey}:dead`);

    return new AppConfigService({
      NODE_ENV: "test",
      PERSISTENCE_DRIVER: "memory",
      STREAM_DRIVER: "redis",
      REDIS_URL: redisUrl,
      EVENT_STREAM_KEY: streamKey,
      EVENT_STREAM_GROUP: "test-processors",
      EVENT_STREAM_MAX_DELIVERIES: "3",
      EVENT_STREAM_VISIBILITY_TIMEOUT_MS: "80",
      EVENT_STREAM_CONSUMER_NAME: consumer,
    });
  }

  async function streamFor(consumer: string, streamKey: string) {
    const stream = new RedisEventStream(config(streamKey, consumer));
    await stream.onModuleInit();
    streams.push(stream);
    return stream;
  }

  function newKey(): string {
    return `insightos:test:${randomBytes(8).toString("hex")}`;
  }

  it("reclaims an idle pending entry for another consumer", async () => {
    const streamKey = newKey();
    const alice = await streamFor("alice", streamKey);
    const bob = await streamFor("bob", streamKey);

    const id = await alice.publish({ eventId: "evt-1" });

    const first = await alice.consume(8, 0);
    expect(first).toHaveLength(1);
    expect(first[0]!.id).toBe(id);
    expect(first[0]!.deliveryCount).toBe(1);
    // Crash: no ack.

    const immediate = await bob.consume(8, 0);
    expect(immediate).toHaveLength(0);

    await sleep(120);

    const reclaimed = await bob.consume(8, 0);
    expect(reclaimed).toHaveLength(1);
    expect(reclaimed[0]!.id).toBe(id);
    expect(reclaimed[0]!.payload).toEqual({ eventId: "evt-1" });
    expect(reclaimed[0]!.deliveryCount).toBeGreaterThanOrEqual(2);

    await bob.acknowledge(id);
    expect(await bob.depth()).toBe(0);
  });

  it("dead-letters a poison payload after N deliveries on Redis", async () => {
    const streamKey = newKey();
    const stream = await streamFor("worker", streamKey);
    const worker = new EventWorkerService(
      { handle: async () => { throw new Error("poison"); } } as unknown as ProcessingService,
      config(streamKey, "worker"),
      stream,
      { sweep: async () => ({ organizations: 0, eventsDeleted: 0, signalsDeleted: 0 }) } as RetentionService,
      new MemoryEventRepository(),
    );

    await stream.publish({ eventId: "evt-poison" });

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const result = await worker.drainOnce(8, 0);
      expect(result.claimed).toBe(1);
      if (attempt < 3) {
        expect(result.deadLettered).toBe(0);
        await sleep(120);
      } else {
        expect(result.deadLettered).toBe(1);
      }
    }

    expect(await stream.depth()).toBe(0);
    expect(await stream.deadLetterDepth()).toBe(1);

    const after = await worker.drainOnce(8, 0);
    expect(after.claimed).toBe(0);
  });

  it("reports pending count and queued event ids", async () => {
    const streamKey = newKey();
    const stream = await streamFor("worker", streamKey);

    expect(await stream.pendingCount()).toBe(0);
    expect(await stream.queuedEventIds(8)).toEqual(new Set());

    await stream.publish({ eventId: "evt-a" });
    await stream.publish({ eventId: "evt-b" });

    expect(await stream.depth()).toBe(2);
    expect(await stream.queuedEventIds(8)).toEqual(new Set(["evt-a", "evt-b"]));

    const claimed = await stream.consume(1, 0);
    expect(claimed).toHaveLength(1);
    expect(await stream.pendingCount()).toBe(1);
  });
});

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
