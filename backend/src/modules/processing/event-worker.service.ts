import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from "@nestjs/common";

import { ProcessingService } from "./processing.service";
import { AppConfigService } from "../../config/config.service";
import { RetentionService } from "../entitlements/retention.service";
import {
  EVENT_REPOSITORY,
  EVENT_STREAM,
  type EventRepository,
  type EventStream,
  type StreamMessage,
} from "../../ports";
import { runWithOrganizationRls } from "../../infrastructure/prisma/rls-context";
import type { EventQueuedMessage } from "../ingestion/ingestion.service";

/**
 * The event worker.
 *
 * Consumes from the stream, processes, and acknowledges. Failure handling is the
 * substance here: a message that keeps failing must eventually stop being
 * retried, or one poison event blocks the queue behind it indefinitely.
 *
 * Retries are driven by the stream's own redelivery count rather than by an
 * in-process counter, so the budget survives a worker crash — which is exactly
 * when it matters.
 *
 * The loop is started from `worker.ts`, or from this class's bootstrap hook
 * when `EMBEDDED_WORKER=true` so the API process can consume on Render Free
 * (which has no worker plan). Unique consumer names plus an atomic pending
 * claim keep two processes from evaluating the same event.
 */

export interface DrainResult {
  claimed: number;
  processed: number;
  failed: number;
  deadLettered: number;
}

export interface ReconcileResult {
  reclaimed: number;
  reenqueued: number;
  examined: number;
}

@Injectable()
export class EventWorkerService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(EventWorkerService.name);
  private running = false;
  private readonly stop = new AbortController();
  private loop: Promise<void> | undefined;

  constructor(
    private readonly processing: ProcessingService,
    private readonly config: AppConfigService,
    @Inject(EVENT_STREAM) private readonly stream: EventStream,
    private readonly retention: RetentionService,
    @Inject(EVENT_REPOSITORY) private readonly events: EventRepository,
  ) {}

  get isRunning(): boolean {
    return this.running;
  }

  /**
   * Processes one batch. Separated from the polling loop so tests can drive the
   * worker deterministically instead of racing a timer.
   */
  async drainOnce(batchSize?: number, blockMs?: number, signal?: AbortSignal): Promise<DrainResult> {
    const count = batchSize ?? this.config.get("EVENT_STREAM_BATCH_SIZE");
    const block = blockMs ?? this.config.get("EVENT_STREAM_BLOCK_MS");
    const concurrency = this.config.get("EVENT_STREAM_CONCURRENCY");

    const messages = await this.stream.consume<EventQueuedMessage>(count, block);
    const result: DrainResult = {
      claimed: messages.length,
      processed: 0,
      failed: 0,
      deadLettered: 0,
    };

    const maxDeliveries = this.config.get("EVENT_STREAM_MAX_DELIVERIES");
    const abort = signal ?? this.stop.signal;

    await mapLimit(messages, concurrency, abort, async (message) => {
      await this.processOne(message, result, maxDeliveries);
    });

    return result;
  }

  private async processOne(
    message: StreamMessage<EventQueuedMessage>,
    result: DrainResult,
    maxDeliveries: number,
  ): Promise<void> {
    try {
      await runWithOrganizationRls(message.payload.organizationId, () =>
        this.processing.handle(message.payload, message.deliveryCount),
      );
      await this.stream.acknowledge(message.id);
      result.processed += 1;
    } catch (error) {
      result.failed += 1;

      if (message.deliveryCount >= maxDeliveries) {
        const reason = error instanceof Error ? error.message : "unknown error";
        await this.stream.deadLetter(message.id, reason);
        result.deadLettered += 1;

        // Logged at error level because a dead-letter is a message the system
        // has given up on: it needs a human, and it will not appear again.
        this.logger.error(
          { messageId: message.id, deliveryCount: message.deliveryCount, err: error },
          "Message exhausted its retry budget and was dead-lettered",
        );
      } else {
        // Not acknowledged, so the stream will redeliver it.
        this.logger.warn(
          { messageId: message.id, deliveryCount: message.deliveryCount, err: error },
          "Message processing failed; will be retried",
        );
      }
    }
  }

  /**
   * Claims idle PEL entries by draining (consume uses XAUTOCLAIM) and
   * re-enqueues DB events that have been pending longer than the stale
   * threshold and are missing from the stream. Safe to run repeatedly:
   * already-queued ids are skipped, and `handle` is idempotent.
   *
   * XAUTOCLAIM is not called on its own: claiming without hydrating would park
   * those ids in this process's PEL, where XREADGROUP `>` never returns them.
   */
  async reconcile(now = Date.now()): Promise<ReconcileResult> {
    const batch = this.config.get("EVENT_WORKER_RECONCILE_BATCH");
    const staleMs = this.config.get("EVENT_WORKER_STALE_PENDING_MS");

    let reclaimed = 0;
    try {
      const drain = await this.drainOnce(batch, 0, this.stop.signal);
      reclaimed = drain.claimed;
    } catch (error) {
      this.logger.warn({ err: error }, "Stale stream drain failed");
    }

    let queued: Set<string>;
    try {
      queued = await this.stream.queuedEventIds(Math.max(batch * 4, 256));
    } catch (error) {
      this.logger.warn({ err: error }, "Could not list queued event ids");
      queued = new Set();
    }

    const stale = await this.events.listStalePending(now - staleMs, batch);
    let reenqueued = 0;

    for (const event of stale) {
      if (this.stop.signal.aborted) break;
      if (queued.has(event.eventId)) continue;
      try {
        await this.stream.publish({
          organizationId: event.organizationId,
          eventId: event.eventId,
          scopeKey: event.scopeKey,
        } satisfies EventQueuedMessage);
        queued.add(event.eventId);
        reenqueued += 1;
      } catch (error) {
        this.logger.warn(
          { err: error, eventId: event.eventId },
          "Failed to re-enqueue a stale pending event",
        );
      }
      if (reenqueued >= batch) break;
    }

    if (reenqueued > 0 || reclaimed > 0) {
      this.logger.log(
        { reclaimed, reenqueued, examined: stale.length },
        "Event worker reconciliation pass",
      );
    }

    return { reclaimed, reenqueued, examined: stale.length };
  }

  /**
   * Long-running poll loop. Started by the worker entrypoint, and by the API
   * when `EMBEDDED_WORKER=true`.
   */
  async run(signal?: AbortSignal): Promise<void> {
    if (signal) {
      if (signal.aborted) this.stop.abort();
      else signal.addEventListener("abort", () => this.stop.abort(), { once: true });
    }

    if (this.running) return;
    this.running = true;
    this.logger.log("Event worker started");

    const work = this.loopBody();
    this.loop ??= work;

    try {
      await work;
    } finally {
      this.running = false;
      this.logger.log("Event worker stopped");
    }
  }

  private async loopBody(): Promise<void> {
    const sweepEvery = this.config.get("RETENTION_SWEEP_INTERVAL_MS");
    const reconcileEvery = this.config.get("EVENT_WORKER_RECONCILE_INTERVAL_MS");
    const batchSize = this.config.get("EVENT_STREAM_BATCH_SIZE");
    const blockMs = this.config.get("EVENT_STREAM_BLOCK_MS");
    let lastSweep = 0;
    let lastReconcile = 0;

    while (!this.stop.signal.aborted) {
      const now = Date.now();
      if (now - lastSweep >= sweepEvery) {
        lastSweep = now;
        try {
          await this.retention.sweep();
        } catch (error) {
          this.logger.error({ err: error }, "Retention sweep failed");
        }
      }

      if (now - lastReconcile >= reconcileEvery) {
        lastReconcile = now;
        try {
          await this.reconcile(now);
        } catch (error) {
          this.logger.error({ err: error }, "Event reconciliation failed");
        }
      }

      let result: DrainResult;
      try {
        // consume() XAUTOCLAIMs idle PEL entries on every drain, then reads
        // new messages. BLOCK yields the event loop for HTTP on the same process.
        result = await this.drainOnce(batchSize, blockMs, this.stop.signal);
      } catch (error) {
        this.logger.error({ err: error }, "Event worker drain failed");
        await delay(500, this.stop.signal);
        continue;
      }

      // Nothing waiting: pause briefly so an idle worker does not spin. With a
      // blocking stream read this is belt and braces, but the in-memory
      // adapter does not block.
      if (result.claimed === 0) {
        await delay(250, this.stop.signal);
      }
    }
  }

  async onApplicationBootstrap(): Promise<void> {
    if (!this.config.get("EMBEDDED_WORKER")) return;
    this.logger.log(
      "EMBEDDED_WORKER=true; starting the event consumer inside the API process",
    );
    this.loop = this.run().catch((error: unknown) => {
      this.logger.error({ err: error }, "Embedded event worker stopped with an error");
    });
  }

  async onModuleDestroy(): Promise<void> {
    if (!this.running && this.loop === undefined) return;
    this.logger.log("Stopping event worker: no new reads; in-flight item will finish");
    this.stop.abort();
    if (this.loop) await this.loop;
  }
}

/**
 * Runs at most `limit` tasks at once. Stops starting new work when `signal` is
 * aborted, then waits for whatever is already in flight. The input array is the
 * only buffer — COUNT already bounded it.
 */
async function mapLimit<T>(
  items: readonly T[],
  limit: number,
  signal: AbortSignal | undefined,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  const executing = new Set<Promise<void>>();

  for (const item of items) {
    if (signal?.aborted) break;
    const tracked: Promise<void> = fn(item).finally(() => executing.delete(tracked));
    executing.add(tracked);
    if (executing.size >= limit) {
      await Promise.race(executing);
    }
  }

  await Promise.all(executing);
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}
