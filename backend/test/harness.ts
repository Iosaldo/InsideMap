import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";

import type { MemberStatus, ProcessConfigRecord } from "../src/ports";
import type { Role } from "../src/domain/identity/permissions";

/**
 * End-to-end harness.
 *
 * Boots the real application — the real guards, the real parser limits, the real
 * exception filter, the real pipeline — with the in-memory adapter set. Nothing
 * is stubbed, so these tests exercise the code that ships rather than a
 * simplified stand-in.
 *
 * Environment is set before `AppModule` is imported because the infrastructure
 * module chooses its adapters at module construction.
 */

export interface Harness {
  app: INestApplication;
  organizationId: string;
  apiKey: string;
  /** Non-secret handle used in webhook URLs. */
  integrationHandle: string;
  webhookSecret: string;
  /** Processes queued events synchronously; returns how many were handled. */
  drain: () => Promise<number>;
  close: () => Promise<void>;
  /** Registers a second tenant, for isolation tests. */
  addTenant: (organizationId: string) => Promise<{ apiKey: string }>;
  /** Writes a process configuration, which has no API of its own yet. */
  seedProcess: (record: Partial<ProcessConfigRecord> & { scopeKey: string }) => void;
  /** Creates a person with a role, since there is no self-service signup. */
  seedUser: (input: {
    email: string;
    password: string;
    role: Role;
    name?: string;
    organizationId?: string;
    status?: MemberStatus;
  }) => Promise<void>;
}

export async function createHarness(options: { scopes?: string[] } = {}): Promise<Harness> {
  process.env.NODE_ENV = "test";
  process.env.PERSISTENCE_DRIVER = "memory";
  process.env.STREAM_DRIVER = "memory";
  process.env.LOG_LEVEL = "fatal";
  // Well above what any single test sends, so rate limiting never masks the
  // behaviour under test.
  process.env.INGEST_RATE_LIMIT_PER_MINUTE = "5000";

  const { AppModule } = await import("../src/app.module");
  const { configureApp } = await import("../src/bootstrap");
  const { AppConfigService } = await import("../src/config/config.service");
  const { ApiKeyService } = await import("../src/modules/auth/api-key.service");
  const { MemoryApiKeyRepository, MemoryProcessConfigRepository, MemoryUserRepository } =
    await import("../src/infrastructure/memory/memory.adapters");
  const { hashPassword } = await import("../src/domain/identity/password");
  const { EventWorkerService } = await import("../src/modules/processing/event-worker.service");

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication({ logger: false });

  configureApp(app, app.get(AppConfigService));
  await app.init();

  const apiKeys = app.get(ApiKeyService);
  const repository = app.get(MemoryApiKeyRepository);
  const processConfigs = app.get(MemoryProcessConfigRepository);
  const userRepository = app.get(MemoryUserRepository);
  let userCounter = 0;
  const worker = app.get(EventWorkerService);

  const scopes = options.scopes ?? [
    "events:write",
    "events:read",
    "signals:read",
    "signals:write",
    "processes:read",
  ];
  const organizationId = "org_primary";
  const webhookSecret = "whsec_test_secret_value";

  const issued = apiKeys.issue();
  repository.seed({
    id: "key_primary",
    organizationId,
    name: "primary",
    prefix: issued.prefix,
    hash: issued.hash,
    scopes,
    createdAt: Date.now(),
    lastUsedAt: null,
    expiresAt: null,
    revokedAt: null,
    webhookSecret,
  });

  let tenantCounter = 0;

  return {
    app,
    organizationId,
    apiKey: issued.plaintext,
    integrationHandle: issued.prefix,
    webhookSecret,
    async drain() {
      // Loop because a batch larger than the drain size would otherwise be left
      // behind.
      let total = 0;
      for (;;) {
        const result = await worker.drainOnce(64, 0);
        total += result.processed;
        if (result.claimed === 0) break;
      }
      return total;
    },
    async close() {
      await app.close();
    },
    seedProcess(record) {
      const slug = record.slug ?? record.scopeKey.split(":").pop() ?? record.scopeKey;
      processConfigs.seed({
        id: record.id ?? `pcfg_${slug}`,
        organizationId: record.organizationId ?? organizationId,
        scopeKey: record.scopeKey,
        slug,
        displayName: record.displayName ?? slug,
        domain: record.domain ?? "Unassigned",
        owner: record.owner ?? "Unassigned",
        ownerTeam: record.ownerTeam ?? "Unassigned",
        description: record.description ?? "",
        businessImpact: record.businessImpact ?? 0.5,
        slaTargetMs: record.slaTargetMs ?? null,
        costPerFailure: record.costPerFailure ?? null,
        currency: record.currency ?? "EUR",
      });
    },
    async seedUser(input) {
      userCounter += 1;
      const userId = `usr_${userCounter}`;

      userRepository.seedUser({
        id: userId,
        email: input.email,
        name: input.name ?? input.email,
        passwordHash: await hashPassword(input.password),
        mfaEnabled: false,
        createdAt: Date.now(),
        lastActiveAt: null,
        disabledAt: null,
      });

      userRepository.seedMembership({
        id: `mem_${userCounter}`,
        userId,
        organizationId: input.organizationId ?? organizationId,
        role: input.role,
        team: "Platform",
        status: input.status ?? "active",
        joinedAt: Date.now(),
      });
    },
    async addTenant(otherOrganizationId: string) {
      tenantCounter += 1;
      const other = apiKeys.issue();
      repository.seed({
        id: `key_other_${tenantCounter}`,
        organizationId: otherOrganizationId,
        name: "secondary",
        prefix: other.prefix,
        hash: other.hash,
        scopes,
        createdAt: Date.now(),
        lastUsedAt: null,
        expiresAt: null,
        revokedAt: null,
        webhookSecret: null,
      });
      return { apiKey: other.plaintext };
    },
  };
}

/** The first-party event envelope, with sensible defaults. */
export function eventBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    source: "checkout-service",
    eventType: "checkout.payment.completed",
    timestamp: new Date().toISOString(),
    sourceEventId: `evt-${Math.random().toString(36).slice(2, 12)}`,
    entityType: "order",
    entityId: "ord_1",
    correlationId: "corr_1",
    outcome: "success",
    durationMs: 200,
    payload: { amount: 1000 },
    ...overrides,
  };
}
