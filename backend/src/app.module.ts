import { Module, type MiddlewareConsumer, type NestModule } from "@nestjs/common";

import { RequestContextMiddleware } from "./common/middleware/request-context.middleware";
import { AppConfigModule } from "./config/config.module";
import { DetectionEngine } from "./domain/detection/engine";
import { ErrorRateDetector } from "./domain/detection/detectors/error-rate.detector";
import { LatencyDetector } from "./domain/detection/detectors/latency.detector";
import { SlaBreachDetector } from "./domain/detection/detectors/sla-breach.detector";
import { GenericWebhookAdapter } from "./domain/events/adapters/generic.adapter";
import { GitHubAdapter } from "./domain/events/adapters/github.adapter";
import { SlackAdapter } from "./domain/events/adapters/slack.adapter";
import { SourceAdapterRegistry } from "./domain/events/adapters/source-adapter";
import { StripeAdapter } from "./domain/events/adapters/stripe.adapter";
import { InfrastructureModule } from "./infrastructure/infrastructure.module";
import { AccountsController } from "./modules/accounts/accounts.controller";
import { AccountsService } from "./modules/accounts/accounts.service";
import { ApiKeyGuard } from "./modules/auth/api-key.guard";
import { ApiKeyService } from "./modules/auth/api-key.service";
import { ProvisioningGuard } from "./modules/auth/provisioning.guard";
import { WebhookGuard } from "./modules/auth/webhook.guard";
import { WebhookSignatureService } from "./modules/auth/webhook-signature.service";
import { RateLimitGuard } from "./common/guards/rate-limit.guard";
import { HealthController } from "./modules/health/health.controller";
import { IngestionController } from "./modules/ingestion/ingestion.controller";
import { IngestionService } from "./modules/ingestion/ingestion.service";
import { EventWorkerService } from "./modules/processing/event-worker.service";
import { ProcessingService } from "./modules/processing/processing.service";
import { SignalsController } from "./modules/signals/signals.controller";
import { ID_GENERATOR, type IdGenerator } from "./ports";

/**
 * Composition root.
 *
 * The detector set and the adapter registry are assembled here and nowhere else,
 * so adding a detector or an integration is a one-line change in a single file
 * rather than an edit threaded through the engine.
 */
@Module({
  imports: [AppConfigModule, InfrastructureModule.forRoot()],
  controllers: [HealthController, AccountsController, IngestionController, SignalsController],
  providers: [
    ApiKeyService,
    WebhookSignatureService,
    ApiKeyGuard,
    WebhookGuard,
    ProvisioningGuard,
    RateLimitGuard,
    AccountsService,
    IngestionService,
    ProcessingService,
    EventWorkerService,
    {
      provide: SourceAdapterRegistry,
      useFactory: () =>
        new SourceAdapterRegistry([
          new GenericWebhookAdapter(),
          new StripeAdapter(),
          new GitHubAdapter(),
          new SlackAdapter(),
        ]),
    },
    {
      provide: DetectionEngine,
      useFactory: (ids: IdGenerator) =>
        new DetectionEngine(
          [new ErrorRateDetector(), new LatencyDetector(), new SlaBreachDetector()],
          ids,
        ),
      inject: [ID_GENERATOR],
    },
  ],
  exports: [EventWorkerService, ProcessingService],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestContextMiddleware).forRoutes("*");
  }
}
