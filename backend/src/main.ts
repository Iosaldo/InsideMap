import "reflect-metadata";

import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";

import { AppModule } from "./app.module";
import { configureApp, configureOpenApi } from "./bootstrap";
import { AppConfigService } from "./config/config.service";
import { seedMemoryCredential } from "./modules/auth/memory-credential";

/**
 * API entrypoint.
 *
 * Serves HTTP only. Event processing runs in a separate worker process
 * (`worker.ts`) so that a burst of detection work cannot starve request
 * handling, and so the two can be scaled independently.
 */
async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  const config = app.get(AppConfigService);
  const logger = new Logger("Bootstrap");

  configureApp(app, config);
  if (!config.isProduction) {
    // The schema describes every endpoint including their auth requirements;
    // it is not served in production without an explicit decision.
    configureOpenApi(app, config.get("API_BASE_PATH"));
  }

  // The in-memory driver starts empty, including of credentials.
  await seedMemoryCredential(app, config);

  // Lets Kubernetes and Docker stop the process without severing in-flight
  // requests, and gives Prisma and Redis a chance to close cleanly.
  app.enableShutdownHooks();

  const port = config.get("PORT");
  await app.listen(port);

  logger.log(
    `InsightOS API listening on :${port}${config.get("API_BASE_PATH")} ` +
      `[persistence=${config.get("PERSISTENCE_DRIVER")} stream=${config.get("STREAM_DRIVER")}]`,
  );
}

void bootstrap().catch((error: unknown) => {
  // Configuration and connection failures land here. Exiting non-zero is what
  // makes an orchestrator roll the deployment back instead of serving errors.
  console.error("Failed to start InsightOS API", error);
  process.exit(1);
});
