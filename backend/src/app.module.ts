import { Module, type DynamicModule, type MiddlewareConsumer, type NestModule } from "@nestjs/common";
import { APP_GUARD, APP_INTERCEPTOR } from "@nestjs/core";

import { RequestContextMiddleware } from "./common/middleware/request-context.middleware";
import { AppConfigModule } from "./config/config.module";
import { DetectionEngine } from "./domain/detection/engine";
import { CiHealthDetector } from "./domain/detection/detectors/ci-health.detector";
import { ErrorRateDetector } from "./domain/detection/detectors/error-rate.detector";
import { LatencyDetector } from "./domain/detection/detectors/latency.detector";
import { SlaBreachDetector } from "./domain/detection/detectors/sla-breach.detector";
import { GenericWebhookAdapter } from "./domain/events/adapters/generic.adapter";
import { GitHubAdapter } from "./domain/events/adapters/github.adapter";
import { PostgresAdapter } from "./domain/events/adapters/postgres.adapter";
import { SlackAdapter } from "./domain/events/adapters/slack.adapter";
import { SourceAdapterRegistry } from "./domain/events/adapters/source-adapter";
import { StripeAdapter } from "./domain/events/adapters/stripe.adapter";
import { InfrastructureModule } from "./infrastructure/infrastructure.module";
import { RlsInterceptor } from "./infrastructure/prisma/rls.interceptor";
import { AccountsController } from "./modules/accounts/accounts.controller";
import { AccountsService } from "./modules/accounts/accounts.service";
import { ApiKeyAuthenticator } from "./modules/auth/api-key.authenticator";
import { ApiKeyService } from "./modules/auth/api-key.service";
import { AuthController } from "./modules/auth/auth.controller";
import { AuthService } from "./modules/auth/auth.service";
import { AuthenticationGuard } from "./modules/auth/authentication.guard";
import { IpAllowlistService } from "./modules/auth/ip-allowlist.service";
import { MfaService } from "./modules/auth/mfa.service";
import { PasswordService } from "./modules/auth/password.service";
import { PasswordResetService } from "./modules/auth/password-reset.service";
import { OAuthController } from "./modules/auth/oauth/oauth.controller";
import { OAuthService } from "./modules/auth/oauth/oauth.service";
import { OAuthProviderRegistry } from "./modules/auth/oauth/providers";
import { ProvisioningGuard } from "./modules/auth/provisioning.guard";
import { TokenService } from "./modules/auth/token.service";
import { WebhookGuard } from "./modules/auth/webhook.guard";
import { SlackWebhookGuard } from "./modules/auth/slack-webhook.guard";
import { WebhookSignatureService } from "./modules/auth/webhook-signature.service";
import { PublicRateLimitGuard } from "./common/guards/public-rate-limit.guard";
import { RateLimitGuard } from "./common/guards/rate-limit.guard";
import { HealthController } from "./modules/health/health.controller";
import { IngestionController } from "./modules/ingestion/ingestion.controller";
import { IngestionService } from "./modules/ingestion/ingestion.service";
import { OverviewController } from "./modules/overview/overview.controller";
import { ProcessesController } from "./modules/processes/processes.controller";
import { ProcessesService } from "./modules/processes/processes.service";
import { RecommendationsController } from "./modules/recommendations/recommendations.controller";
import { RecommendationsService } from "./modules/recommendations/recommendations.service";
import { SimulationsController } from "./modules/simulations/simulations.controller";
import { SimulationsService } from "./modules/simulations/simulations.service";
import { IntegrationsController } from "./modules/integrations/integrations.controller";
import { IntegrationsService } from "./modules/integrations/integrations.service";
import { IntegrationsOAuthService } from "./modules/integrations/integrations-oauth.service";
import { ConnectorRegistry } from "./modules/integrations/connectors/connector.registry";
import { GitHubConnector } from "./modules/integrations/connectors/github.connector";
import { PostgresConnector } from "./modules/integrations/connectors/postgres.connector";
import { SlackConnector } from "./modules/integrations/connectors/slack.connector";
import { AppConfigService } from "./config/config.service";
import { OrganizationController } from "./modules/organization/organization.controller";
import { OrganizationService } from "./modules/organization/organization.service";
import { EntitlementsService } from "./modules/entitlements/entitlements.service";
import { RetentionService } from "./modules/entitlements/retention.service";
import { BillingService } from "./modules/billing/billing.service";
import {
  BillingController,
  BillingWebhookController,
  PlansController,
} from "./modules/billing/billing.controller";
import { NotificationsController } from "./modules/notifications/notifications.controller";
import { OverviewService } from "./modules/overview/overview.service";
import { AiController } from "./modules/ai/ai.controller";
import { AiService } from "./modules/ai/ai.service";
import { AiToolsService } from "./modules/ai/ai.tools";
import { McpController } from "./modules/ai/mcp/mcp.controller";
import { McpService } from "./modules/ai/mcp/mcp.service";
import { AiAuditService } from "./modules/ai/governance/ai-audit.service";
import { AiObservability } from "./modules/ai/governance/ai-observability";
import { AiRateLimitGuard } from "./modules/ai/governance/ai-rate-limit.guard";
import { AiSchedulerService } from "./modules/ai/governance/ai-scheduler.service";
import { LlmClient } from "./modules/ai/llm.client";
import { EmbeddingsClient } from "./modules/ai/rag/embeddings.client";
import { RagController } from "./modules/ai/rag/rag.controller";
import { RagService } from "./modules/ai/rag/rag.service";
import { MlClient } from "./modules/ai/ml/ml.client";
import { MlController } from "./modules/ai/ml/ml.controller";
import { MlService } from "./modules/ai/ml/ml.service";
import { EventWorkerService } from "./modules/processing/event-worker.service";
import { ConnectorLifecycleService } from "./modules/integrations/connector-lifecycle.service";
import { ProcessingService } from "./modules/processing/processing.service";
import { SignalDispatcherService } from "./modules/processing/signal-dispatcher.service";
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
  // `InfrastructureModule.forRoot()` is called from `forRoot()` below, not
  // here: a decorator argument runs at import time, which is how a rejected
  // environment used to crash the process before `bootstrap()` could print it.
  imports: [AppConfigModule],
  controllers: [
    AuthController,
    OAuthController,
    HealthController,
    AccountsController,
    IngestionController,
    EventsController,
    SignalsController,
    OverviewController,
    ProcessesController,
    RecommendationsController,
    SimulationsController,
    IntegrationsController,
    OrganizationController,
    NotificationsController,
    BillingController,
    BillingWebhookController,
    PlansController,
  ],
  providers: [
    { provide: APP_GUARD, useClass: AuthenticationGuard },
    { provide: APP_INTERCEPTOR, useClass: RlsInterceptor },
    ApiKeyService,
    ApiKeyAuthenticator,
    PasswordService,
    PasswordResetService,
    MfaService,
    OAuthService,
    TokenService,
    AuthService,
    WebhookSignatureService,
    AuthenticationGuard,
    IpAllowlistService,
    WebhookGuard,
    SlackWebhookGuard,
    ProvisioningGuard,
    RateLimitGuard,
    PublicRateLimitGuard,
    AccountsService,
    IngestionService,
    ProcessingService,
    SignalDispatcherService,
    EventWorkerService,
    OverviewService,
    ProcessesService,
    RecommendationsService,
    SimulationsService,
    IntegrationsService,
    IntegrationsOAuthService,
    ConnectorLifecycleService,
    EntitlementsService,
    RetentionService,
    BillingService,
    {
      // Same reason as `OAuthProviderRegistry` below: the constructor takes its
      // list as an argument with a default, which DI would try to resolve.
      provide: ConnectorRegistry,
      useFactory: (config: AppConfigService) =>
        new ConnectorRegistry([
          new GitHubConnector(),
          new SlackConnector(),
          new PostgresConnector({
            allowPrivate: config.get("POSTGRES_CONNECTOR_ALLOW_PRIVATE") === "true",
            allowLoopback: config.get("NODE_ENV") !== "production",
            allowInsecureSsl: config.get("NODE_ENV") !== "production",
          }),
        ]),
      inject: [AppConfigService],
    },
    OrganizationService,
    {
      // A factory, because the registry takes its provider list as a
      // constructor argument with a default — which Nest's DI would otherwise
      // try to resolve as an injectable.
      provide: OAuthProviderRegistry,
      useFactory: () => new OAuthProviderRegistry(),
    },
    {
      provide: SourceAdapterRegistry,
      useFactory: () =>
        new SourceAdapterRegistry([
          new GenericWebhookAdapter(),
          new StripeAdapter(),
          new GitHubAdapter(),
          new SlackAdapter(),
          new PostgresAdapter(),
        ]),
    },
    {
      provide: DetectionEngine,
      useFactory: (ids: IdGenerator) =>
        new DetectionEngine(
          [
            new ErrorRateDetector(),
            new LatencyDetector(),
            new SlaBreachDetector(),
            // Calibrated for CI's shape rather than transactional traffic; the
            // gates the other three use are unreachable at a repository's volume.
            new CiHealthDetector(),
          ],
          ids,
        ),
      inject: [ID_GENERATOR],
    },
  ],
  exports: [EventWorkerService, ProcessingService],
})
export class AppModule implements NestModule {
  /**
   * Assembles the graph.
   *
   * A static factory rather than a populated `@Module({...})` decorator because
   * `InfrastructureModule.forRoot()` validates the environment, and a decorator
   * argument is evaluated while this file is being imported — before the
   * entrypoint's `bootstrap()` has been called, and so before anything is in a
   * position to catch what it throws. A rejected environment escaped as an
   * uncaught exception at module-evaluation time and took the process with it.
   *
   * Calling this from inside `bootstrap()` puts the failure back on the normal
   * path, where the entrypoint's `.catch` reports it and exits non-zero.
   */
  static forRoot(): DynamicModule {
    return {
      module: AppModule,
      imports: [AppConfigModule, InfrastructureModule.forRoot()],
      controllers: [
        AuthController,
        OAuthController,
        HealthController,
        AccountsController,
        IngestionController,
        EventsController,
        SignalsController,
        OverviewController,
        ProcessesController,
        RecommendationsController,
        SimulationsController,
        IntegrationsController,
        OrganizationController,
        NotificationsController,
        AiController,
        McpController,
        RagController,
        MlController,
      ],
      providers: [
        { provide: APP_GUARD, useClass: AuthenticationGuard },
        ApiKeyService,
        ApiKeyAuthenticator,
        PasswordService,
        PasswordResetService,
        OAuthService,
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
        SignalDispatcherService,
        EventWorkerService,
        OverviewService,
        ProcessesService,
        RecommendationsService,
        SimulationsService,
        IntegrationsService,
        IntegrationsOAuthService,
        {
          // Same reason as `OAuthProviderRegistry` below: the constructor takes its
          // list as an argument with a default, which DI would try to resolve.
          provide: ConnectorRegistry,
          useFactory: (config: AppConfigService) =>
            new ConnectorRegistry([
              new GitHubConnector(),
              new SlackConnector(),
              new PostgresConnector({
                allowPrivate: config.get("POSTGRES_CONNECTOR_ALLOW_PRIVATE") === "true",
                allowLoopback: config.get("NODE_ENV") !== "production",
                allowInsecureSsl: config.get("NODE_ENV") !== "production",
              }),
            ]),
          inject: [AppConfigService],
        },
        OrganizationService,
        LlmClient,
        EmbeddingsClient,
        RagService,
        MlClient,
        MlService,
        AiToolsService,
        AiService,
        McpService,
        AiAuditService,
        AiObservability,
        AiRateLimitGuard,
        AiSchedulerService,
        {
          // A factory, because the registry takes its provider list as a
          // constructor argument with a default — which Nest's DI would otherwise
          // try to resolve as an injectable.
          provide: OAuthProviderRegistry,
          useFactory: () => new OAuthProviderRegistry(),
        },
        {
          provide: SourceAdapterRegistry,
          useFactory: () =>
            new SourceAdapterRegistry([
              new GenericWebhookAdapter(),
              new StripeAdapter(),
              new GitHubAdapter(),
              new SlackAdapter(),
              new PostgresAdapter(),
            ]),
        },
        {
          provide: DetectionEngine,
          useFactory: (ids: IdGenerator) =>
            new DetectionEngine(
              [
                new ErrorRateDetector(),
                new LatencyDetector(),
                new SlaBreachDetector(),
                // Calibrated for CI's shape rather than transactional traffic; the
                // gates the other three use are unreachable at a repository's volume.
                new CiHealthDetector(),
              ],
              ids,
            ),
          inject: [ID_GENERATOR],
        },
      ],
      exports: [EventWorkerService, ProcessingService],
    };
  }

  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestContextMiddleware).forRoutes("*");
  }
}
