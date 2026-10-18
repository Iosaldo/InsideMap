import { Inject, Injectable, Logger } from "@nestjs/common";

import { ProcessingService } from "./processing.service";
import { AppConfigService } from "../../config/config.service";
import { RetentionService } from "../entitlements/retention.service";
import { EVENT_STREAM, type EventStream } from "../../ports";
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
 */

export interface DrainResult {
  claimed: number;
  processed: number;
  failed: number;
  deadLettered: number;
}

@Injectable()
export class EventWorkerService {
  private readonly logger = new Logger(EventWorkerService.name);
  private running = false;

  constructor(
    private readonly processing: ProcessingService,
    private readonly config: AppConfigService,
    @Inject(EVENT_STREAM) private readonly stream: EventStream,
    private readonly retention: RetentionService,
  ) {}

  /**
   * Processes one batch. Separated from the polling loop so tests can drive the
   * worker deterministically instead of racing a timer.
   */
  async drainOnce(batchSize = 32, blockMs = 0): Promise<DrainResult> {
    const messages = await this.stream.consume<EventQueuedMessage>(batchSize, blockMs);
    const result: DrainResult = {
      claimed: messages.length,
      processed: 0,
      failed: 0,
      deadLettered: 0,
    };

    const maxDeliveries = this.config.get("EVENT_STREAM_MAX_DELIVERIES");

    for (const message of messages) {
      try {
        await this.processing.handle(message.payload);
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

    return result;
  }

  /** Long-running poll loop. Started by the worker entrypoint, not by the API. */
  async run(signal?: AbortSignal): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.logger.log("Event worker started");

    try {
      const sweepEvery = this.config.get("RETENTION_SWEEP_INTERVAL_MS");
      let lastSweep = 0;

      while (!signal?.aborted) {
        const now = Date.now();
        if (now - lastSweep >= sweepEvery) {
          lastSweep = now;
          try {
            await this.retention.sweep();
          } catch (error) {
            this.logger.error({ err: error }, "Retention sweep failed");
          }
        }

        const result = await this.drainOnce(32, 2000);

        // Nothing waiting: pause briefly so an idle worker does not spin. With a
        // blocking stream read this is belt and braces, but the in-memory
        // adapter does not block.
        if (result.claimed === 0) {
          await delay(250, signal);
        }
      }
    } finally {
      this.running = false;
      this.logger.log("Event worker stopped");
    }
  }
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
