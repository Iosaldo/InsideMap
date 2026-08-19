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
<<<<<<< HEAD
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
=======
  /** Operator token accepted by `POST /accounts`; null when provisioning is off. */
  provisioningToken: string | null;
>>>>>>> origin/main
}

/** Long enough to satisfy the 32-character minimum the config schema enforces. */
const DEFAULT_PROVISIONING_TOKEN = "test-provisioning-token-0123456789abcdef";

export async function createHarness(
  options: {
    scopes?: string[];
    /** Pass null to boot with provisioning disabled, as an unconfigured deployment is. */
    provisioningToken?: string | null;
  } = {},
): Promise<Harness> {
  process.env.NODE_ENV = "test";
  process.env.PERSISTENCE_DRIVER = "memory";
  process.env.STREAM_DRIVER = "memory";
  process.env.LOG_LEVEL = "fatal";
  // Well above what any single test sends, so rate limiting never masks the
  // behaviour under test.
  process.env.INGEST_RATE_LIMIT_PER_MINUTE = "5000";

  // Assigned rather than left alone because the variable survives between tests
  // in a file, and a previous harness that enabled provisioning must not leak
  // into one that is asserting it is disabled.
  const provisioningToken =
    options.provisioningToken === undefined ? DEFAULT_PROVISIONING_TOKEN : options.provisioningToken;
  if (provisioningToken === null) delete process.env.PROVISIONING_TOKEN;
  else process.env.PROVISIONING_TOKEN = provisioningToken;

  const { AppModule } = await import("../src/app.module");
  const { configureApp } = await import("../src/bootstrap");
  const { AppConfigService } = await import("../src/config/config.service");
  const { ApiKeyService } = await import("../src/modules/auth/api-key.service");
<<<<<<< HEAD
  const { MemoryApiKeyRepository, MemoryProcessConfigRepository, MemoryUserRepository } =
    await import("../src/infrastructure/memory/memory.adapters");
  const { hashPassword } = await import("../src/domain/identity/password");
=======
  const { MemoryApiKeyRepository, MemoryProcessConfigRepository } = await import(
    "../src/infrastructure/memory/memory.adapters"
  );
>>>>>>> origin/main
  const { EventWorkerService } = await import("../src/modules/processing/event-worker.service");
  const { PasswordService } = await import("../src/modules/auth/password.service");
  const { AuthService } = await import("../src/modules/auth/auth.service");
  const { MemoryUserRepository } = await import("../src/infrastructure/memory/memory.adapters");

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
  const passwords = app.get(PasswordService);
  const auth = app.get(AuthService);
  const users = app.get(MemoryUserRepository);
  const processConfigs = app.get(MemoryProcessConfigRepository);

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
  let userCounter = 0;

  return {
    app,
    organizationId,
    provisioningToken,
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
    configureProcess(config) {
      processConfigs.seed({
        organizationId: config.organizationId ?? organizationId,
        scopeKey: config.scopeKey,
        displayName: config.displayName ?? config.scopeKey,
        businessImpact: config.businessImpact ?? 0.5,
        slaTargetMs: config.slaTargetMs ?? null,
        costPerFailure: config.costPerFailure ?? null,
        currency: config.currency ?? "EUR",
      });
    },
    async createUser(options = {}) {
      userCounter += 1;
      const email = options.email ?? `person${userCounter}@example.test`;
      const password = options.password ?? "correct-horse-battery-staple";
      const userId = `usr_test_${userCounter}`;

      await users.create({
        id: userId,
        email,
        name: `Person ${userCounter}`,
        passwordHash: await passwords.hash(password),
        status: options.status ?? "active",
        mfaEnabled: false,
        avatarTone: 1,
        lastActiveAt: null,
        createdAt: Date.now(),
      });

      await users.upsertMembership({
        id: `mem_test_${userCounter}`,
        organizationId: options.organizationId ?? organizationId,
        userId,
        role: options.role ?? "operator",
        team: "Platform",
        status: options.status ?? "active",
        joinedAt: Date.now(),
        revokedAt: null,
      });

      return { userId, email, password };
    },
    async signIn(email: string, password: string) {
      const result = await auth.login({
        email,
        password,
        origin: { ip: "127.0.0.1", userAgent: "harness", requestId: null },
      });
      return { accessToken: result.accessToken, refreshToken: result.refreshToken };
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
