import "reflect-metadata";
// Registered before the application graph is required, so that a module which
// throws while being evaluated still reports itself. See `fatal.ts`.
import "./fatal";
import "./config/load-env";

import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";

import { AppModule } from "./app.module";
import { configureApp, configureOpenApi } from "./bootstrap";
import { AppConfigService } from "./config/config.service";

/**
 * API entrypoint.
 *
 * Serves HTTP. Event processing normally runs in a separate worker process
 * (`worker.ts`). Set `EMBEDDED_WORKER=true` to run the same `EventWorkerService`
 * loop inside this process — the Render Free option, because that plan has no
 * worker service. Unique consumer names and an atomic pending claim keep a
 * dedicated worker from double-processing if both ever run.
 *
 * Render Free web services sleep after 15 minutes idle. The loop pauses with
 * the process; reconciliation catches up on the next request.
 */
async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule.forRoot(), { bufferLogs: true });
  const config = app.get(AppConfigService);
  const logger = new Logger("Bootstrap");

  configureApp(app, config);
  if (!config.isProduction) {
    // The schema describes every endpoint including their auth requirements;
    // it is not served in production without an explicit decision.
    configureOpenApi(app, config.get("API_BASE_PATH"));
  }

  // Lets Kubernetes and Docker stop the process without severing in-flight
  // requests, and gives Prisma and Redis a chance to close cleanly.
  app.enableShutdownHooks();

  const port = config.get("PORT");
  await app.listen(port, "0.0.0.0");

  logger.log(
    `InsideMap API listening on :${port}${config.get("API_BASE_PATH")} ` +
      `[persistence=${config.get("PERSISTENCE_DRIVER")} stream=${config.get("STREAM_DRIVER")}]`,
  );
}

void bootstrap().catch((error: unknown) => {
  // Configuration and connection failures land here. Exiting non-zero is what
  // makes an orchestrator roll the deployment back instead of serving errors.
  console.error("Failed to start InsideMap API", error);
  process.exit(1);
});
