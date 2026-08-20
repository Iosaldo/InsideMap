import { Module, type MiddlewareConsumer, type NestModule } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";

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
import { ApiKeyAuthenticator } from "./modules/auth/api-key.authenticator";
import { ApiKeyService } from "./modules/auth/api-key.service";
import { AuthController } from "./modules/auth/auth.controller";
import { AuthService } from "./modules/auth/auth.service";
import { AuthenticationGuard } from "./modules/auth/authentication.guard";
import { PasswordService } from "./modules/auth/password.service";
import { ProvisioningGuard } from "./modules/auth/provisioning.guard";
import { TokenService } from "./modules/auth/token.service";
import { WebhookGuard } from "./modules/auth/webhook.guard";
import { WebhookSignatureService } from "./modules/auth/webhook-signature.service";
import { PublicRateLimitGuard } from "./common/guards/public-rate-limit.guard";
import { RateLimitGuard } from "./common/guards/rate-limit.guard";
import { HealthController } from "./modules/health/health.controller";
import { IngestionController } from "./modules/ingestion/ingestion.controller";
import { IngestionService } from "./modules/ingestion/ingestion.service";
import { OverviewController } from "./modules/overview/overview.controller";
import { EventWorkerService } from "./modules/processing/event-worker.service";
import { ProcessingService } from "./modules/processing/processing.service";
import { EventsController } from "./modules/events/events.controller";
import { SignalsController } from "./modules/signals/signals.controller";
import { ID_GENERATOR, type IdGenerator } from "./ports";

/**
 * Composition root.
 *
 * The detector set and the adapter registry are assembled here and nowhere else,
 * so adding a detector or an integration is a one-line change in a single file
 * rather than an edit threaded through the engine.
 *
 * Authentication is registered as an `APP_GUARD` rather than per controller, so
 * the default for a new route is "protected" and exposure has to be written
 * down with `@Public()`. Getting this the other way round is how an endpoint
 * ships unguarded: nothing fails, nothing warns, and the omission is invisible
 * in review.
 */
@Module({
  imports: [AppConfigModule, InfrastructureModule.forRoot()],
  controllers: [
    AuthController,
    HealthController,
    AccountsController,
    IngestionController,
    EventsController,
    SignalsController,
    OverviewController,
  ],
  providers: [
    { provide: APP_GUARD, useClass: AuthenticationGuard },
    ApiKeyService,
    ApiKeyAuthenticator,
    PasswordService,
    TokenService,
    AuthService,
    WebhookSignatureService,
    AuthenticationGuard,
    WebhookGuard,
    ProvisioningGuard,
    RateLimitGuard,
    PublicRateLimitGuard,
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
