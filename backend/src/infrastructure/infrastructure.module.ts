import { Global, Module, type Provider } from "@nestjs/common";

import { SystemClock, UlidGenerator } from "./identity";
import {
  MemoryAccountRepository,
  MemoryEmailVerificationRepository,
  MemoryApiKeyRepository,
  MemoryAuditLog,
  MemoryBaselineStore,
  MemoryConditionStore,
  MemoryEventRepository,
  MemoryEventStream,
  MemoryProcessConfigRepository,
  MemoryProcessRepository,
  MemoryRecommendationRepository,
  MemorySimulationRepository,
  MemoryIntegrationRepository,
  MemoryIntegrationCredentialRepository,
  MemoryIntegrationResourceRepository,
  MemoryIntegrationSyncRepository,
  MemoryNotificationRepository,
  MemoryFederatedAccountRepository,
  MemoryMfaBackupCodeRepository,
  MemoryMfaChallengeRepository,
  MemoryPasswordResetRepository,
  MemorySettingsRepository,
  MemoryWebhookRepository,
  MemorySessionRepository,
  MemorySignalRepository,
  MemoryUserRepository,
  MemoryRagDocumentRepository,
  MemoryMlPredictionRepository,
  MemoryAiInteractionRepository,
} from "./memory/memory.adapters";
import {
  PrismaAccountRepository,
  PrismaEmailVerificationRepository,
  PrismaApiKeyRepository,
  PrismaAuditLog,
  PrismaBaselineStore,
  PrismaConditionStore,
  PrismaEventRepository,
  PrismaProcessConfigRepository,
  PrismaProcessRepository,
  PrismaRecommendationRepository,
  PrismaSimulationRepository,
  PrismaIntegrationRepository,
  PrismaIntegrationCredentialRepository,
  PrismaIntegrationResourceRepository,
  PrismaIntegrationSyncRepository,
  PrismaNotificationRepository,
  PrismaFederatedAccountRepository,
  PrismaMfaBackupCodeRepository,
  PrismaMfaChallengeRepository,
  PrismaPasswordResetRepository,
  PrismaSettingsRepository,
  PrismaWebhookRepository,
  PrismaSessionRepository,
  PrismaSignalRepository,
  PrismaUserRepository,
  PrismaRagDocumentRepository,
  PrismaMlPredictionRepository,
  PrismaAiInteractionRepository,
} from "./prisma/prisma.adapters";
import { PrismaService, createRlsPrisma } from "./prisma/prisma.service";
import { RedisEventStream } from "./redis/redis-event-stream";
import { CircuitBreaker } from "./resilience/circuit-breaker";
import { AesEncryptor } from "./crypto/aes-encryptor";
import { NoopEmailSender } from "./email/noop-email-sender";
import { NodemailerEmailSender } from "./email/nodemailer-email-sender";
import { WebhookEmailSender } from "./email/webhook-email-sender";
import { MemoryRateLimiter } from "./rate-limit/memory-rate-limiter";
import { RedisRateLimiter } from "./rate-limit/redis-rate-limiter";
import { MemoryOAuthNonceStore } from "./oauth/memory-oauth-nonce.store";
import { RedisOAuthNonceStore } from "./oauth/redis-oauth-nonce.store";
import { AppConfigService } from "../config/config.service";
import {
  ACCOUNT_REPOSITORY,
  EMAIL_SENDER,
  EMAIL_VERIFICATION_REPOSITORY,
  ENCRYPTOR,
  API_KEY_REPOSITORY,
  AUDIT_LOG,
  BASELINE_STORE,
  CLOCK,
  CONDITION_STORE,
  EVENT_REPOSITORY,
  EVENT_STREAM,
  ID_GENERATOR,
  PROCESS_CONFIG_REPOSITORY,
  PROCESS_REPOSITORY,
  RECOMMENDATION_REPOSITORY,
  SIMULATION_REPOSITORY,
  INTEGRATION_REPOSITORY,
  INTEGRATION_CREDENTIAL_REPOSITORY,
  INTEGRATION_RESOURCE_REPOSITORY,
  INTEGRATION_SYNC_REPOSITORY,
  NOTIFICATION_REPOSITORY,
  FEDERATED_ACCOUNT_REPOSITORY,
  MFA_BACKUP_CODE_REPOSITORY,
  MFA_CHALLENGE_REPOSITORY,
  PASSWORD_RESET_REPOSITORY,
  SETTINGS_REPOSITORY,
  WEBHOOK_REPOSITORY,
  SESSION_REPOSITORY,
  SIGNAL_REPOSITORY,
  USER_REPOSITORY,
  RAG_DOCUMENT_REPOSITORY,
  ML_PREDICTION_REPOSITORY,
  AI_INTERACTION_REPOSITORY,
  RATE_LIMITER,
  OAUTH_NONCE_STORE,
  BILLING_STORE,
  BILLING_PROVIDER,
} from "../ports";
import { MemoryBillingStore } from "./memory/billing.store";
import { PrismaBillingStore } from "./prisma/billing.store";
import { MemoryBillingProvider } from "./billing/memory.provider";
import { StripeBillingProvider } from "./billing/stripe.provider";
/**
 * Binds ports to adapters.
 *
 * The driver is chosen once, here, from configuration. Nothing above this module
 * knows which implementation it received — services depend on the port symbol,
 * so swapping Postgres for the in-memory store is an environment variable rather
 * than a code change.
 *
 * Prisma and Redis providers are only constructed when their driver is selected,
 * so running with `PERSISTENCE_DRIVER=memory` never opens a database connection
 * and does not require the infrastructure to exist.
 */
function persistenceProviders(config: AppConfigService): Provider[] {
  if (config.get("PERSISTENCE_DRIVER") === "memory") {
    return [
      MemoryEventRepository,
      MemorySignalRepository,
      MemoryBaselineStore,
      MemoryConditionStore,
      MemoryApiKeyRepository,
      MemoryAccountRepository,
      MemoryEmailVerificationRepository,
      MemoryUserRepository,
      MemorySessionRepository,
      MemoryAuditLog,
      MemoryProcessConfigRepository,
      MemoryProcessRepository,
      MemoryRecommendationRepository,
      MemorySimulationRepository,
      MemoryIntegrationRepository,
      MemoryIntegrationCredentialRepository,
      MemoryIntegrationResourceRepository,
      MemoryIntegrationSyncRepository,
      MemoryNotificationRepository,
      MemoryFederatedAccountRepository,
      MemoryMfaChallengeRepository,
      MemoryMfaBackupCodeRepository,
      MemoryPasswordResetRepository,
  MemorySettingsRepository,
      MemoryWebhookRepository,
      MemoryRagDocumentRepository,
      MemoryMlPredictionRepository,
      MemoryAiInteractionRepository,
      { provide: EVENT_REPOSITORY, useExisting: MemoryEventRepository },
      { provide: SIGNAL_REPOSITORY, useExisting: MemorySignalRepository },
      { provide: BASELINE_STORE, useExisting: MemoryBaselineStore },
      { provide: CONDITION_STORE, useExisting: MemoryConditionStore },
      { provide: API_KEY_REPOSITORY, useExisting: MemoryApiKeyRepository },
      { provide: ACCOUNT_REPOSITORY, useExisting: MemoryAccountRepository },
      { provide: EMAIL_VERIFICATION_REPOSITORY, useExisting: MemoryEmailVerificationRepository },
      { provide: USER_REPOSITORY, useExisting: MemoryUserRepository },
      { provide: SESSION_REPOSITORY, useExisting: MemorySessionRepository },
      { provide: AUDIT_LOG, useExisting: MemoryAuditLog },
      { provide: PROCESS_CONFIG_REPOSITORY, useExisting: MemoryProcessConfigRepository },
      { provide: PROCESS_REPOSITORY, useExisting: MemoryProcessRepository },
      { provide: RECOMMENDATION_REPOSITORY, useExisting: MemoryRecommendationRepository },
      { provide: SIMULATION_REPOSITORY, useExisting: MemorySimulationRepository },
      { provide: INTEGRATION_REPOSITORY, useExisting: MemoryIntegrationRepository },
      {
        provide: INTEGRATION_CREDENTIAL_REPOSITORY,
        useExisting: MemoryIntegrationCredentialRepository,
      },
      {
        provide: INTEGRATION_RESOURCE_REPOSITORY,
        useExisting: MemoryIntegrationResourceRepository,
      },
      { provide: INTEGRATION_SYNC_REPOSITORY, useExisting: MemoryIntegrationSyncRepository },
      { provide: NOTIFICATION_REPOSITORY, useExisting: MemoryNotificationRepository },
      { provide: WEBHOOK_REPOSITORY, useExisting: MemoryWebhookRepository },
      { provide: PASSWORD_RESET_REPOSITORY, useExisting: MemoryPasswordResetRepository },
      { provide: MFA_CHALLENGE_REPOSITORY, useExisting: MemoryMfaChallengeRepository },
      { provide: MFA_BACKUP_CODE_REPOSITORY, useExisting: MemoryMfaBackupCodeRepository },
      { provide: FEDERATED_ACCOUNT_REPOSITORY, useExisting: MemoryFederatedAccountRepository },
      { provide: SETTINGS_REPOSITORY, useExisting: MemorySettingsRepository },
      { provide: RAG_DOCUMENT_REPOSITORY, useExisting: MemoryRagDocumentRepository },
      { provide: ML_PREDICTION_REPOSITORY, useExisting: MemoryMlPredictionRepository },
      { provide: AI_INTERACTION_REPOSITORY, useExisting: MemoryAiInteractionRepository },
      MemoryBillingStore,
      { provide: BILLING_STORE, useExisting: MemoryBillingStore },
    ];
  }

  return [
    PrismaService,
    PrismaEventRepository,
    PrismaSignalRepository,
    PrismaBaselineStore,
    PrismaConditionStore,
    PrismaApiKeyRepository,
    PrismaAccountRepository,
    PrismaEmailVerificationRepository,
    PrismaUserRepository,
    PrismaSessionRepository,
    PrismaAuditLog,
    PrismaProcessConfigRepository,
    PrismaProcessRepository,
    PrismaRecommendationRepository,
    PrismaSimulationRepository,
    PrismaIntegrationRepository,
    PrismaIntegrationCredentialRepository,
    PrismaIntegrationResourceRepository,
    PrismaIntegrationSyncRepository,
    PrismaNotificationRepository,
    PrismaFederatedAccountRepository,
    PrismaMfaChallengeRepository,
    PrismaMfaBackupCodeRepository,
    PrismaPasswordResetRepository,
  PrismaSettingsRepository,
    PrismaWebhookRepository,
    PrismaRagDocumentRepository,
    PrismaMlPredictionRepository,
    PrismaAiInteractionRepository,
    { provide: EVENT_REPOSITORY, useExisting: PrismaEventRepository },
    { provide: SIGNAL_REPOSITORY, useExisting: PrismaSignalRepository },
    { provide: BASELINE_STORE, useExisting: PrismaBaselineStore },
    { provide: CONDITION_STORE, useExisting: PrismaConditionStore },
    { provide: API_KEY_REPOSITORY, useExisting: PrismaApiKeyRepository },
    { provide: ACCOUNT_REPOSITORY, useExisting: PrismaAccountRepository },
    { provide: EMAIL_VERIFICATION_REPOSITORY, useExisting: PrismaEmailVerificationRepository },
    { provide: USER_REPOSITORY, useExisting: PrismaUserRepository },
    { provide: SESSION_REPOSITORY, useExisting: PrismaSessionRepository },
    { provide: AUDIT_LOG, useExisting: PrismaAuditLog },
    { provide: PROCESS_CONFIG_REPOSITORY, useExisting: PrismaProcessConfigRepository },
    { provide: PROCESS_REPOSITORY, useExisting: PrismaProcessRepository },
    { provide: RECOMMENDATION_REPOSITORY, useExisting: PrismaRecommendationRepository },
    { provide: SIMULATION_REPOSITORY, useExisting: PrismaSimulationRepository },
    { provide: INTEGRATION_REPOSITORY, useExisting: PrismaIntegrationRepository },
    {
      provide: INTEGRATION_CREDENTIAL_REPOSITORY,
      useExisting: PrismaIntegrationCredentialRepository,
    },
    {
      provide: INTEGRATION_RESOURCE_REPOSITORY,
      useExisting: PrismaIntegrationResourceRepository,
    },
    { provide: INTEGRATION_SYNC_REPOSITORY, useExisting: PrismaIntegrationSyncRepository },
    { provide: NOTIFICATION_REPOSITORY, useExisting: PrismaNotificationRepository },
    { provide: WEBHOOK_REPOSITORY, useExisting: PrismaWebhookRepository },
    { provide: PASSWORD_RESET_REPOSITORY, useExisting: PrismaPasswordResetRepository },
    { provide: MFA_CHALLENGE_REPOSITORY, useExisting: PrismaMfaChallengeRepository },
    { provide: MFA_BACKUP_CODE_REPOSITORY, useExisting: PrismaMfaBackupCodeRepository },
    { provide: FEDERATED_ACCOUNT_REPOSITORY, useExisting: PrismaFederatedAccountRepository },
    { provide: SETTINGS_REPOSITORY, useExisting: PrismaSettingsRepository },
    { provide: RAG_DOCUMENT_REPOSITORY, useExisting: PrismaRagDocumentRepository },
    { provide: ML_PREDICTION_REPOSITORY, useExisting: PrismaMlPredictionRepository },
    { provide: AI_INTERACTION_REPOSITORY, useExisting: PrismaAiInteractionRepository },
    PrismaBillingStore,
    { provide: BILLING_STORE, useExisting: PrismaBillingStore },
  ];
}

function streamProviders(config: AppConfigService): Provider[] {
  if (config.get("STREAM_DRIVER") === "memory") {
    return [MemoryEventStream, { provide: EVENT_STREAM, useExisting: MemoryEventStream }];
  }
  return [RedisEventStream, { provide: EVENT_STREAM, useExisting: RedisEventStream }];
}

function emailProviders(config: AppConfigService): Provider[] {
  if (config.get("SMTP_HOST") && config.get("EMAIL_FROM")) {
    return [NodemailerEmailSender, { provide: EMAIL_SENDER, useExisting: NodemailerEmailSender }];
  }
  if (config.get("EMAIL_WEBHOOK_URL") && config.get("EMAIL_FROM")) {
    return [WebhookEmailSender, { provide: EMAIL_SENDER, useExisting: WebhookEmailSender }];
  }
  return [NoopEmailSender, { provide: EMAIL_SENDER, useExisting: NoopEmailSender }];
}

function billingProviderBinding(config: AppConfigService): Provider[] {
  const stripeReady = Boolean(config.get("STRIPE_SECRET_KEY") && config.get("STRIPE_WEBHOOK_SECRET"));
  if (stripeReady) {
    return [StripeBillingProvider, { provide: BILLING_PROVIDER, useExisting: StripeBillingProvider }];
  }
  if (config.get("NODE_ENV") === "test" || config.get("PERSISTENCE_DRIVER") === "memory") {
    return [MemoryBillingProvider, { provide: BILLING_PROVIDER, useExisting: MemoryBillingProvider }];
  }
  return [StripeBillingProvider, { provide: BILLING_PROVIDER, useExisting: StripeBillingProvider }];
}

function rateLimitProviders(config: AppConfigService): Provider[] {
  const memory = [MemoryRateLimiter];
  if (config.get("STREAM_DRIVER") === "redis") {
    return [
      ...memory,
      RedisRateLimiter,
      { provide: RATE_LIMITER, useExisting: RedisRateLimiter },
    ];
  }
  return [...memory, { provide: RATE_LIMITER, useExisting: MemoryRateLimiter }];
}

function oauthNonceProviders(config: AppConfigService): Provider[] {
  if (config.get("STREAM_DRIVER") === "redis") {
    return [RedisOAuthNonceStore, { provide: OAUTH_NONCE_STORE, useExisting: RedisOAuthNonceStore }];
  }
  return [MemoryOAuthNonceStore, { provide: OAUTH_NONCE_STORE, useExisting: MemoryOAuthNonceStore }];
}

@Global()
@Module({})
export class InfrastructureModule {
  static forRoot() {
    // Configuration is read eagerly so provider selection happens at module
    // construction; a factory would defer it past the point of decision.
    const config = new AppConfigService();

    const providers: Provider[] = [
      { provide: CLOCK, useClass: SystemClock },
      { provide: ID_GENERATOR, useClass: UlidGenerator },
      // Encryption is the same operation whether the ciphertext lands in
      // Postgres or in a Map. Email and rate-limit adapters are chosen below.
      { provide: ENCRYPTOR, useClass: AesEncryptor },
      CircuitBreaker,
      ...emailProviders(config),
      ...rateLimitProviders(config),
      ...oauthNonceProviders(config),
      ...persistenceProviders(config),
      ...streamProviders(config),
      ...billingProviderBinding(config),
    ];

    return {
      module: InfrastructureModule,
      providers,
      exports: [
        CLOCK,
        ID_GENERATOR,
        ENCRYPTOR,
        EMAIL_SENDER,
        RATE_LIMITER,
        OAUTH_NONCE_STORE,
        CircuitBreaker,
        EVENT_REPOSITORY,
        SIGNAL_REPOSITORY,
        BASELINE_STORE,
        CONDITION_STORE,
        API_KEY_REPOSITORY,
        ACCOUNT_REPOSITORY,
        EMAIL_VERIFICATION_REPOSITORY,
        USER_REPOSITORY,
        SESSION_REPOSITORY,
        AUDIT_LOG,
        PROCESS_CONFIG_REPOSITORY,
        PROCESS_REPOSITORY,
        RECOMMENDATION_REPOSITORY,
        SIMULATION_REPOSITORY,
        INTEGRATION_REPOSITORY,
        INTEGRATION_CREDENTIAL_REPOSITORY,
        INTEGRATION_RESOURCE_REPOSITORY,
        INTEGRATION_SYNC_REPOSITORY,
        NOTIFICATION_REPOSITORY,
        WEBHOOK_REPOSITORY,
        PASSWORD_RESET_REPOSITORY,
        MFA_CHALLENGE_REPOSITORY,
        MFA_BACKUP_CODE_REPOSITORY,
        FEDERATED_ACCOUNT_REPOSITORY,
        SETTINGS_REPOSITORY,
        RAG_DOCUMENT_REPOSITORY,
        ML_PREDICTION_REPOSITORY,
        AI_INTERACTION_REPOSITORY,
        BILLING_STORE,
        BILLING_PROVIDER,
        EVENT_STREAM,
        MemoryRateLimiter,
        // Concrete classes are exported too so that seeding and tests can reach
        // adapter-specific helpers (`MemoryApiKeyRepository.seed`) without
        // weakening the port abstraction for application code.
        ...(config.get("PERSISTENCE_DRIVER") === "memory"
          ? [
              MemoryApiKeyRepository,
              MemoryEventRepository,
              MemorySignalRepository,
              MemoryUserRepository,
              MemorySessionRepository,
              MemoryAuditLog,
              MemoryProcessConfigRepository,
              MemoryProcessRepository,
              MemoryRecommendationRepository,
              MemorySimulationRepository,
              MemoryIntegrationRepository,
              MemoryIntegrationCredentialRepository,
              MemoryIntegrationResourceRepository,
              MemoryIntegrationSyncRepository,
              MemoryNotificationRepository,
              MemoryWebhookRepository,
              MemoryBillingStore,
            ]
          : [
              {
                provide: PrismaService,
                inject: [AppConfigService],
                useFactory: (config: AppConfigService) => createRlsPrisma(config),
              },
            ]),
        ...(config.get("STREAM_DRIVER") === "memory" ? [MemoryEventStream] : [RedisEventStream]),
      ],
    };
  }
}
