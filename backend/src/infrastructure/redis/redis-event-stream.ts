import { hostname } from "node:os";

import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import Redis from "ioredis";

import { AppConfigService } from "../../config/config.service";
import type { EventStream, StreamMessage } from "../../ports";

/**
 * Redis Streams adapter.
 *
 * Uses a consumer group rather than plain pub/sub. Pub/sub drops messages when
 * no subscriber is connected, which would mean a worker restart silently loses
 * every event that arrived during it. A consumer group retains messages until
 * they are acknowledged, which is what makes at-least-once delivery — and
 * therefore the idempotency work upstream — actually mean something.
 */
@Injectable()
export class RedisEventStream implements EventStream, OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisEventStream.name);
  private readonly client: Redis;
  private readonly streamKey: string;
  private readonly deadLetterKey: string;
  private readonly group: string;
  private readonly consumerName: string;

  constructor(private readonly config: AppConfigService) {
    this.client = new Redis(config.get("REDIS_URL") ?? "redis://localhost:6379", {
      maxRetriesPerRequest: 3,
      // Fail fast rather than queueing commands forever while Redis is down;
      // the readiness probe should report unhealthy, not hang.
      enableOfflineQueue: false,
      lazyConnect: true,
    });

    this.streamKey = config.get("EVENT_STREAM_KEY");
    this.deadLetterKey = `${this.streamKey}:dead`;
    this.group = config.get("EVENT_STREAM_GROUP");
    // Distinct per process so two consumers (API + worker, or two replicas)
    // never share a PEL. Render sets RENDER_INSTANCE_ID per instance.
    this.consumerName =
      config.get("EVENT_STREAM_CONSUMER_NAME") ??
      `${process.env.RENDER_INSTANCE_ID ?? process.env.HOSTNAME ?? hostname()}-${process.pid}`;
  }

  async onModuleInit(): Promise<void> {
    await this.client.connect();
    await this.ensureGroup();
  }

  async onModuleDestroy(): Promise<void> {
    this.client.disconnect();
  }

  private async ensureGroup(): Promise<void> {
    try {
      // MKSTREAM creates the stream if absent, so startup order between API and
      // worker does not matter.
      await this.client.xgroup("CREATE", this.streamKey, this.group, "0", "MKSTREAM");
      this.logger.log(`Created consumer group ${this.group}`);
    } catch (error) {
      // BUSYGROUP simply means another replica created it first.
      if (error instanceof Error && error.message.includes("BUSYGROUP")) return;
      throw error;
    }
  }

  async publish(payload: unknown): Promise<string> {
    return this.client.xadd(
      this.streamKey,
      "*",
      "payload",
      JSON.stringify(payload),
    ) as Promise<string>;
  }

  async consume<T>(count: number, blockMs: number): Promise<StreamMessage<T>[]> {
    // Idle PEL entries first: a worker that died mid-batch left these claimed
    // by a consumer that will never ack. XREADGROUP `>` never returns them.
    const reclaimed = await this.reclaimIdle(count);
    const remaining = count - reclaimed.length;
    const fresh =
      remaining > 0 ? await this.readNew(remaining, reclaimed.length > 0 ? 0 : blockMs) : [];

    return this.hydrate([...reclaimed, ...fresh]);
  }

  async reclaimStale(count: number): Promise<number> {
    const claimed = await this.reclaimIdle(count);
    return claimed.length;
  }

  async pendingCount(): Promise<number> {
    // XPENDING without a range is the summary: [count, minId, maxId, consumers].
    const summary = (await this.client.xpending(this.streamKey, this.group)) as
      | [string | number, string | null, string | null, unknown]
      | null;
    return Number(summary?.[0] ?? 0);
  }

  async queuedEventIds(limit: number): Promise<Set<string>> {
    const entries = (await this.client.xrange(
      this.streamKey,
      "-",
      "+",
      "COUNT",
      Math.max(1, limit),
    )) as Array<[string, string[]]>;
    const ids = new Set<string>();
    for (const [, fields] of entries) {
      const payloadIndex = fields.indexOf("payload");
      const raw = payloadIndex >= 0 ? fields[payloadIndex + 1] : undefined;
      if (raw === undefined) continue;
      try {
        const eventId = eventIdFromPayload(JSON.parse(raw));
        if (eventId) ids.add(eventId);
      } catch {
        // Unparseable payloads are the DLQ path in hydrate, not here.
      }
    }
    return ids;
  }

  /**
   * Claims pending entries that have sat idle longer than the visibility
   * timeout, so another consumer can finish what a crashed one started.
   */
  private async reclaimIdle(count: number): Promise<Array<[string, string[]]>> {
    const minIdle = this.config.get("EVENT_STREAM_VISIBILITY_TIMEOUT_MS");

    try {
      // Redis 6.2+: [nextStartId, [[id, fields], ...], [deletedIds]?]
      const result = (await this.client.call(
        "XAUTOCLAIM",
        this.streamKey,
        this.group,
        this.consumerName,
        String(minIdle),
        "0-0",
        "COUNT",
        String(count),
      )) as [string, Array<[string, string[]]>] | null;

      return result?.[1] ?? [];
    } catch (error) {
      this.logger.warn({ error }, "XAUTOCLAIM failed; idle pending entries were not reclaimed");
      return [];
    }
  }

  private async readNew(count: number, blockMs: number): Promise<Array<[string, string[]]>> {
    // Redis `BLOCK 0` waits forever. The port treats 0 as "do not wait" and
    // returns [] when the stream is empty, which is what drainOnce(…, 0) and
    // the reclaim tests rely on. Omit BLOCK rather than passing 0.
    const response = (
      blockMs > 0
        ? await this.client.xreadgroup(
            "GROUP",
            this.group,
            this.consumerName,
            "COUNT",
            count,
            "BLOCK",
            blockMs,
            "STREAMS",
            this.streamKey,
            ">",
          )
        : await this.client.xreadgroup(
            "GROUP",
            this.group,
            this.consumerName,
            "COUNT",
            count,
            "STREAMS",
            this.streamKey,
            ">",
          )
    ) as Array<[string, Array<[string, string[]]>]> | null;

    return response?.[0]?.[1] ?? [];
  }

  private async hydrate<T>(entries: Array<[string, string[]]>): Promise<StreamMessage<T>[]> {
    const counts = await this.deliveryCounts(entries.map(([id]) => id));
    const messages: StreamMessage<T>[] = [];

    for (const [id, fields] of entries) {
      const payloadIndex = fields.indexOf("payload");
      const raw = payloadIndex >= 0 ? fields[payloadIndex + 1] : undefined;
      if (raw === undefined) continue;

      try {
        messages.push({
          id,
          payload: JSON.parse(raw) as T,
          deliveryCount: counts.get(id) ?? 1,
        });
      } catch {
        // Unparseable payload will never become parseable; retrying is pointless.
        await this.deadLetter(id, "payload is not valid JSON");
      }
    }

    return messages;
  }

  /**
   * Redis tracks delivery count in the pending-entries list, so the retry budget
   * survives a worker crash — an in-process counter would reset with the process
   * and retry a poison message forever.
   *
   * `XPENDING key group id id 1` reads *that* entry. `XPENDING … - + 1` returns
   * only the oldest pending message, so every other id in the batch was counted
   * as 1 and the DLQ path never fired.
   */
  private async deliveryCounts(ids: readonly string[]): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    if (ids.length === 0) return counts;

    const pipeline = this.client.pipeline();
    for (const id of ids) {
      pipeline.xpending(this.streamKey, this.group, id, id, 1);
    }

    const results = await pipeline.exec();
    for (const [index, id] of ids.entries()) {
      const tuple = results?.[index];
      const pending = (tuple?.[1] ?? []) as Array<[string, string, number, number]>;
      const entry = pending[0];
      counts.set(id, entry?.[0] === id ? (entry[3] ?? 1) : 1);
    }

    return counts;
  }

  async acknowledge(messageId: string): Promise<void> {
    await this.client.xack(this.streamKey, this.group, messageId);
    // Acknowledged entries stay in the stream until trimmed; deleting keeps it
    // from growing without bound in a deployment with no retention policy.
    await this.client.xdel(this.streamKey, messageId);
  }

  async deadLetter(messageId: string, reason: string): Promise<void> {
    const entries = (await this.client.xrange(
      this.streamKey,
      messageId,
      messageId,
    )) as Array<[string, string[]]>;

    const fields = entries[0]?.[1] ?? [];
    const payloadIndex = fields.indexOf("payload");
    const payload = payloadIndex >= 0 ? (fields[payloadIndex + 1] ?? "null") : "null";

    await this.client
      .multi()
      .xadd(
        this.deadLetterKey,
        "*",
        "payload",
        payload,
        "reason",
        reason,
        "failedAt",
        String(Date.now()),
      )
      .xack(this.streamKey, this.group, messageId)
      .xdel(this.streamKey, messageId)
      .exec();
  }

  async depth(): Promise<number> {
    return this.client.xlen(this.streamKey);
  }

  async deadLetterDepth(): Promise<number> {
    return this.client.xlen(this.deadLetterKey);
  }
}

function eventIdFromPayload(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null) return null;
  if (!("eventId" in payload)) return null;
  const eventId = (payload as { eventId: unknown }).eventId;
  return typeof eventId === "string" && eventId.length > 0 ? eventId : null;
}
