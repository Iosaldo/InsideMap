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
    // Distinct per process so pending entries can be attributed after a crash.
    this.consumerName = `${process.env.HOSTNAME ?? "worker"}-${process.pid}`;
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
    const response = (await this.client.xreadgroup(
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
    )) as Array<[string, Array<[string, string[]]>]> | null;

    if (!response || response.length === 0) return [];

    const entries = response[0]?.[1] ?? [];
    const messages: StreamMessage<T>[] = [];

    for (const [id, fields] of entries) {
      const payloadIndex = fields.indexOf("payload");
      const raw = payloadIndex >= 0 ? fields[payloadIndex + 1] : undefined;
      if (raw === undefined) continue;

      try {
        messages.push({
          id,
          payload: JSON.parse(raw) as T,
          deliveryCount: await this.deliveryCount(id),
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
   */
  private async deliveryCount(id: string): Promise<number> {
    const pending = (await this.client.xpending(
      this.streamKey,
      this.group,
      "-",
      "+",
      1,
      this.consumerName,
    )) as Array<[string, string, number, number]>;

    const entry = pending.find(([entryId]) => entryId === id);
    return entry?.[3] ?? 1;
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
