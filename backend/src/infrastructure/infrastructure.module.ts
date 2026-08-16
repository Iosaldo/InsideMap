import { Global, Module, type Provider } from "@nestjs/common";

import { SystemClock, UlidGenerator } from "./identity";
import {
  MemoryApiKeyRepository,
  MemoryBaselineStore,
  MemoryConditionStore,
  MemoryEventRepository,
  MemoryAuditLogRepository,
  MemoryEventStream,
  MemoryProcessConfigRepository,
  MemoryRefreshTokenRepository,
  MemorySignalRepository,
  MemoryUserRepository,
} from "./memory/memory.adapters";
import {
  PrismaApiKeyRepository,
  PrismaBaselineStore,
  PrismaConditionStore,
  PrismaAuditLogRepository,
  PrismaEventRepository,
  PrismaProcessConfigRepository,
  PrismaRefreshTokenRepository,
  PrismaSignalRepository,
  PrismaUserRepository,
} from "./prisma/prisma.adapters";
import { PrismaService } from "./prisma/prisma.service";
import { RedisEventStream } from "./redis/redis-event-stream";
import { AppConfigService } from "../config/config.service";
import {
  API_KEY_REPOSITORY,
  BASELINE_STORE,
  CLOCK,
  CONDITION_STORE,
  EVENT_REPOSITORY,
  EVENT_STREAM,
  AUDIT_LOG_REPOSITORY,
  ID_GENERATOR,
  PROCESS_CONFIG_REPOSITORY,
  REFRESH_TOKEN_REPOSITORY,
  SIGNAL_REPOSITORY,
  USER_REPOSITORY,
} from "../ports";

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
      MemoryProcessConfigRepository,
      MemoryUserRepository,
      MemoryRefreshTokenRepository,
      MemoryAuditLogRepository,
      { provide: EVENT_REPOSITORY, useExisting: MemoryEventRepository },
      { provide: SIGNAL_REPOSITORY, useExisting: MemorySignalRepository },
      { provide: BASELINE_STORE, useExisting: MemoryBaselineStore },
      { provide: CONDITION_STORE, useExisting: MemoryConditionStore },
      { provide: API_KEY_REPOSITORY, useExisting: MemoryApiKeyRepository },
      { provide: PROCESS_CONFIG_REPOSITORY, useExisting: MemoryProcessConfigRepository },
      { provide: USER_REPOSITORY, useExisting: MemoryUserRepository },
      { provide: REFRESH_TOKEN_REPOSITORY, useExisting: MemoryRefreshTokenRepository },
      { provide: AUDIT_LOG_REPOSITORY, useExisting: MemoryAuditLogRepository },
    ];
  }

  return [
    PrismaService,
    PrismaEventRepository,
    PrismaSignalRepository,
    PrismaBaselineStore,
    PrismaConditionStore,
    PrismaApiKeyRepository,
    PrismaProcessConfigRepository,
    PrismaUserRepository,
    PrismaRefreshTokenRepository,
    PrismaAuditLogRepository,
    { provide: EVENT_REPOSITORY, useExisting: PrismaEventRepository },
    { provide: SIGNAL_REPOSITORY, useExisting: PrismaSignalRepository },
    { provide: BASELINE_STORE, useExisting: PrismaBaselineStore },
    { provide: CONDITION_STORE, useExisting: PrismaConditionStore },
    { provide: API_KEY_REPOSITORY, useExisting: PrismaApiKeyRepository },
    { provide: PROCESS_CONFIG_REPOSITORY, useExisting: PrismaProcessConfigRepository },
    { provide: USER_REPOSITORY, useExisting: PrismaUserRepository },
    { provide: REFRESH_TOKEN_REPOSITORY, useExisting: PrismaRefreshTokenRepository },
    { provide: AUDIT_LOG_REPOSITORY, useExisting: PrismaAuditLogRepository },
  ];
}

function streamProviders(config: AppConfigService): Provider[] {
  if (config.get("STREAM_DRIVER") === "memory") {
    return [MemoryEventStream, { provide: EVENT_STREAM, useExisting: MemoryEventStream }];
  }
  return [RedisEventStream, { provide: EVENT_STREAM, useExisting: RedisEventStream }];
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
      ...persistenceProviders(config),
      ...streamProviders(config),
    ];

    return {
      module: InfrastructureModule,
      providers,
      exports: [
        CLOCK,
        ID_GENERATOR,
        EVENT_REPOSITORY,
        SIGNAL_REPOSITORY,
        BASELINE_STORE,
        CONDITION_STORE,
        API_KEY_REPOSITORY,
        PROCESS_CONFIG_REPOSITORY,
        USER_REPOSITORY,
        REFRESH_TOKEN_REPOSITORY,
        AUDIT_LOG_REPOSITORY,
        EVENT_STREAM,
        // Concrete classes are exported too so that seeding and tests can reach
        // adapter-specific helpers (`MemoryApiKeyRepository.seed`) without
        // weakening the port abstraction for application code.
        ...(config.get("PERSISTENCE_DRIVER") === "memory"
          ? [
              MemoryApiKeyRepository,
              MemoryEventRepository,
              MemorySignalRepository,
              MemoryProcessConfigRepository,
              MemoryUserRepository,
              MemoryAuditLogRepository,
            ]
          : [PrismaService]),
        ...(config.get("STREAM_DRIVER") === "memory" ? [MemoryEventStream] : [RedisEventStream]),
      ],
    };
  }
}
