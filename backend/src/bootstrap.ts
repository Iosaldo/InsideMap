import { json } from "express";
import helmet from "helmet";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import type { INestApplication } from "@nestjs/common";

import { AllExceptionsFilter } from "./common/filters/all-exceptions.filter";
import { RequestTimingInterceptor } from "./common/http/request-timing.interceptor";
import type { AppConfigService } from "./config/config.service";

/**
 * Shared application configuration.
 *
 * Used by both the HTTP entrypoint and the end-to-end tests, so the suite
 * exercises the same middleware, parser limits and error handling as production
 * — a test harness that configures its own app proves the app it configured, not
 * the one that ships.
 */
export function configureApp(app: INestApplication, config: AppConfigService): void {
  app.use(helmet());

  app.enableCors({
    origin: config.get("CORS_ORIGIN").split(",").map((origin) => origin.trim()),
    credentials: true,
    // The two custom headers the API actually reads; anything wider is
    // unnecessary surface.
    allowedHeaders: ["Content-Type", "Authorization", "X-API-Key", "X-Request-Id"],
  });

  // A trace export is a batch, so it gets a larger limit than a single event.
  // Mounted first: the global parser skips a body that is already parsed.
  app.use(`${config.get("API_BASE_PATH")}/otlp`, json({ limit: "1mb" }));

  app.use(
    json({
      limit: config.get("MAX_EVENT_PAYLOAD_BYTES"),
      /**
       * Retains the exact bytes received.
       *
       * Webhook signatures cover the raw body. Re-serialising the parsed object
       * changes key order, unicode escaping and number formatting, so a
       * signature check against `JSON.stringify(req.body)` would fail on valid
       * deliveries — and any "fix" that makes it pass stops it from verifying
       * anything.
       */
      verify: (request, _response, buffer) => {
        (request as { rawBody?: Buffer }).rawBody = Buffer.from(buffer);
      },
    }),
  );

  app.setGlobalPrefix(config.get("API_BASE_PATH"));
  app.useGlobalFilters(new AllExceptionsFilter());
  app.useGlobalInterceptors(new RequestTimingInterceptor());
}

export function configureOpenApi(app: INestApplication, basePath: string): void {
  const document = SwaggerModule.createDocument(
    app,
    new DocumentBuilder()
      .setTitle("InsideMap API")
      .setDescription(
        "Preventive process intelligence. Events provide evidence, detectors raise " +
          "signals, and every signal carries the measurements it rests on.",
      )
      .setVersion("1.0")
      .addApiKey({ type: "apiKey", name: "X-API-Key", in: "header" }, "api-key")
      .build(),
  );

  SwaggerModule.setup(`${basePath}/docs`, app, document);
}
