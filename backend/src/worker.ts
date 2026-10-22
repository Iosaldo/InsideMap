import "reflect-metadata";
// Registered before the application graph is required, so that a module which
// throws while being evaluated still reports itself. See `fatal.ts`.
import "./fatal";
import "./config/load-env";

import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";

import { AppModule } from "./app.module";
import { EventWorkerService } from "./modules/processing/event-worker.service";
import { ConnectorLifecycleService } from "./modules/integrations/connector-lifecycle.service";
import { AiSchedulerService } from "./modules/ai/governance/ai-scheduler.service";

/**
 * Worker entrypoint.
 *
 * Runs the same application container as the API but serves no HTTP. Splitting
 * them means detection work — which is bursty and CPU-bound — cannot delay
 * ingestion, and the two scale on different signals: the API on request rate,
 * the worker on queue depth.
 */
async function bootstrap(): Promise<void> {
  const app = await NestFactory.createApplicationContext(AppModule.forRoot(), { bufferLogs: true });
  const logger = new Logger("Worker");
  const worker = app.get(EventWorkerService);
  const lifecycle = app.get(ConnectorLifecycleService);
  const scheduler = app.get(AiSchedulerService);

  const controller = new AbortController();

  // Stop claiming new messages on shutdown and let the in-flight batch finish,
  // so a deploy does not turn into a burst of redeliveries.
  const shutdown = (reason: string) => {
    logger.log(`Received ${reason}, draining`);
    controller.abort();
  };

  process.once("SIGTERM", () => shutdown("SIGTERM"));
  process.once("SIGINT", () => shutdown("SIGINT"));

  await Promise.all([
    worker.run(controller.signal),
    lifecycle.run(controller.signal),
    scheduler.run(controller.signal),
  ]);
  await app.close();
  logger.log("Worker exited cleanly");
}

void bootstrap().catch((error: unknown) => {
  console.error("Failed to start InsideMap worker", error);
  process.exit(1);
});
