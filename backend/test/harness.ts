import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";

import type { EventStream } from "../src/ports";

/**
 * End-to-end harness.
 *
 * Boots the real application — the real guards, the real parser limits, the real
 * exception filter, the real pipeline — with the in-memory adapter set. Nothing
 * is stubbed, so these tests exercise the code that ships rather than a
 * simplified stand-in.
 *
 * Environment is set before `AppModule.forRoot()` is called because the
 * infrastructure module chooses its adapters as the graph is assembled.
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
  /** Operator token accepted by `POST /accounts`; null when provisioning is off. */
  provisioningToken: string | null;
  /** Declares what the organization configured about a process. */
  configureProcess: (config: {
    scopeKey: string;
    displayName?: string;
    businessImpact?: number;
    slaTargetMs?: number | null;
    costPerFailure?: number | null;
    currency?: "EUR" | "USD" | "GBP";
    /** Overrides how much history detection considers for this scope. */
    detectionWindowMs?: number | null;
    organizationId?: string;
    description?: string;
    domain?: string;
    ownerTeam?: string;
    archived?: boolean;
  }) => void;
  /**
   * Moves the harness clock forward.
   *
   * Time-dependent rules — session idle timeouts, token expiry — cannot be
   * tested by waiting, and testing them by reaching into a repository would
   * prove the repository rather than the rule. This advances the clock every
   * service reads, so the rule is exercised through the real code path.
   */
  advanceClock: (milliseconds: number) => void;
  /** Replaces an OAuth provider with a stand-in, so the flow can be driven without leaving the process. */
  registerOAuthProvider: (provider: { name: "google" | "github" }) => void;
  /**
   * Replaces an integration connector with a stand-in.
   *
   * The authorization flow is the one part of integrations that talks to a third
   * party, and a test that reached api.github.com would be testing GitHub. This
   * swaps the connector while leaving every other layer — controller, guards,
   * state, encryption — real.
   */
  registerConnector: (connector: { vendor: string } & Record<string, unknown>) => void;
  /** Declares a notification, addressed to one person or to the whole tenant. */
  seedNotification: (input: {
    id: string;
    userId?: string | null;
    title?: string;
    organizationId?: string;
    read?: boolean;
  }) => void;
  /**
   * Writes events straight to the store, bypassing ingestion.
   *
   * For volumes that would make an HTTP round trip per event absurd — the
   * delivery aggregate has to be exercised well past the page size the old
   * in-memory tally truncated at, and 1,500 POSTs would test supertest.
   */
  seedEvents: (input: {
    count: number;
    source?: string;
    outcome?: "success" | "failure";
    processingStatus?: "pending" | "processing" | "processed" | "failed" | "duplicate";
    organizationId?: string;
    /** Milliseconds between the reported instant and receipt. Default 0. */
    lagMs?: number;
    /**
     * The process these belong to.
     *
     * Supply it to make the events detectable: they are queued for the worker
     * under this scope, so `drain()` evaluates them. Omit it and they are stored
     * but never evaluated, which is what a pure aggregate test wants.
     */
    processId?: string;
    /** Milliseconds between consecutive events. Default 1. */
    spacingMs?: number;
  }) => Promise<void>;
  /** Declares a connected source. */
  seedIntegration: (input: {
    id: string;
    name?: string;
    vendor?: string;
    state?: "connected" | "degraded" | "error" | "disconnected";
    organizationId?: string;
    apiKeyId?: string | null;
    lastEventAt?: number | null;
    externalId?: string | null;
    authType?: "oauth" | "github_app" | "api_key" | "connection" | "webhook_handover";
  }) => void;
  /** Declares a recommendation for the console to read and decide on. */
  seedRecommendation: (input: {
    id: string;
    title?: string;
    status?: "proposed" | "under-review" | "approved" | "rejected" | "implemented";
    organizationId?: string;
    processConfigId?: string | null;
    evidenceSignalIds?: string[];
  }) => void;
  /** Creates a person with a membership, and signs them in. */
  createUser: (options?: {
    email?: string;
    password?: string;
    role?: string;
    organizationId?: string;
    status?: "active" | "invited" | "suspended";
    /** Defaults to verified so the rest of the suite is not gated on an inbox. */
    verified?: boolean;
  }) => Promise<{ userId: string; email: string; password: string }>;
  signIn: (
    email: string,
    password: string,
  ) => Promise<{ accessToken: string; refreshToken: string }>;
  /**
   * Mints a session without the login gates (email verification, IP allowlist).
   * Used to simulate a session that existed before those gates were enforced.
   */
  issueSession: (
    userId: string,
    organizationId?: string,
  ) => Promise<{ accessToken: string; refreshToken: string }>;
  /** Last captured outbound message; null when nothing was sent. */
  lastOutboundEmail: () => import("../src/ports").OutboundEmail | null;
}

/** Long enough to satisfy the 32-character minimum the config schema enforces. */
const DEFAULT_PROVISIONING_TOKEN = "test-provisioning-token-0123456789abcdef";

export async function createHarness(
  options: {
    scopes?: string[];
    /** Pass null to boot with provisioning disabled, as an unconfigured deployment is. */
    provisioningToken?: string | null;
    /**
     * Extra environment for this harness.
     *
     * Set before `AppModule.forRoot()` is called, because configuration is read
     * as the graph is assembled. Cleared again on `close` so one test's provider
     * credentials cannot leak into the next file's expectations.
     */
    env?: Record<string, string>;
    /** Commercial plan of the primary tenant. Defaults to Free. */
    plan?: import("../src/domain/accounts/account").Plan;
  } = {},
): Promise<Harness> {
  process.env.NODE_ENV = "test";
  process.env.PERSISTENCE_DRIVER = "memory";
  process.env.STREAM_DRIVER = "memory";
  process.env.LOG_LEVEL = "fatal";
  // Well above what any single test sends, so rate limiting never masks the
  // behaviour under test.
  process.env.INGEST_RATE_LIMIT_PER_MINUTE = "5000";
  process.env.SLACK_SIGNING_SECRET ??= "slack_test_signing_secret_value";

  // Assigned rather than left alone because the variable survives between tests
  // in a file, and a previous harness that enabled provisioning must not leak
  // into one that is asserting it is disabled.
  const provisioningToken =
    options.provisioningToken === undefined ? DEFAULT_PROVISIONING_TOKEN : options.provisioningToken;
  if (provisioningToken === null) delete process.env.PROVISIONING_TOKEN;
  else process.env.PROVISIONING_TOKEN = provisioningToken;

  for (const [key, value] of Object.entries(options.env ?? {})) process.env[key] = value;

  const { AppModule } = await import("../src/app.module");
  const { configureApp } = await import("../src/bootstrap");
  const { AppConfigService } = await import("../src/config/config.service");
  const { ApiKeyService } = await import("../src/modules/auth/api-key.service");
  const {
    MemoryAccountRepository,
    MemoryApiKeyRepository,
    MemoryProcessConfigRepository,
    MemoryProcessRepository,
    MemoryRecommendationRepository,
    MemoryIntegrationRepository,
    MemoryNotificationRepository,
    MemoryEventRepository,
  } = await import("../src/infrastructure/memory/memory.adapters");
  const { EventWorkerService } = await import("../src/modules/processing/event-worker.service");
  const { PasswordService } = await import("../src/modules/auth/password.service");
  const { AuthService } = await import("../src/modules/auth/auth.service");
  const { OAuthProviderRegistry } = await import("../src/modules/auth/oauth/providers");
  const { ConnectorRegistry } = await import(
    "../src/modules/integrations/connectors/connector.registry"
  );
  const { MemoryUserRepository } = await import("../src/infrastructure/memory/memory.adapters");

  const { CLOCK, EMAIL_SENDER, EVENT_STREAM, SESSION_REPOSITORY, ID_GENERATOR, BILLING_STORE } = await import("../src/ports");
  const { TokenService } = await import("../src/modules/auth/token.service");

  /**
   * A clock the test can move.
   *
   * Offset rather than a fixed instant, so everything that has already happened
   * keeps a sensible ordering and only the *gap* is synthetic.
   */
  let clockOffset = 0;

  const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot()] })
    .overrideProvider(CLOCK)
    .useValue({ now: () => Date.now() + clockOffset })
    .compile();
  const app = moduleRef.createNestApplication({ logger: false });

  configureApp(app, app.get(AppConfigService));
  await app.init();

  const apiKeys = app.get(ApiKeyService);
  const repository = app.get(MemoryApiKeyRepository);
  const worker = app.get(EventWorkerService);
  const passwords = app.get(PasswordService);
  const auth = app.get(AuthService);
  const tokens = app.get(TokenService);
  const sessions = app.get(SESSION_REPOSITORY);
  const ids = app.get(ID_GENERATOR);
  const users = app.get(MemoryUserRepository);
  const processConfigs = app.get(MemoryProcessConfigRepository);
  const processes = app.get(MemoryProcessRepository);
  const recommendations = app.get(MemoryRecommendationRepository);
  const integrations = app.get(MemoryIntegrationRepository);
  const events = app.get(MemoryEventRepository);
  const stream: EventStream = app.get(EVENT_STREAM);
  const notifications = app.get(MemoryNotificationRepository);
  const accounts = app.get(MemoryAccountRepository);

  const scopes = options.scopes ?? ["events:write", "signals:read", "signals:write"];
  const organizationId = "org_primary";
  const webhookSecret = "whsec_test_secret_value";

  const plan = options.plan ?? "free";

  // The harness tenant predates account creation, so it is registered here —
  // otherwise `/auth/me` could not name the organization a session belongs to.
  accounts.seedOrganization({
    id: organizationId,
    name: "Primary Tenant",
    slug: "primary-tenant",
    plan,
    region: "eu-west-1",
    createdAt: Date.now(),
  });

  const { memorySubscription } = await import("../src/infrastructure/memory/billing.store");
  const billingStore = app.get(BILLING_STORE);
  await billingStore.upsertSubscription(
    memorySubscription({ id: "sub_primary", organizationId, plan }),
  );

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
      for (const key of Object.keys(options.env ?? {})) delete process.env[key];
      await app.close();
    },
    advanceClock(milliseconds) {
      clockOffset += milliseconds;
    },
    registerOAuthProvider(provider) {
      app.get(OAuthProviderRegistry).register(provider as never);
    },
    registerConnector(connector) {
      app.get(ConnectorRegistry).register(connector as never);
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
    seedNotification(input) {
      notifications.seed({
        id: input.id,
        organizationId: input.organizationId ?? organizationId,
        userId: input.userId === undefined ? null : input.userId,
        kind: "critical-signal",
        title: input.title ?? "Checkout error rate above baseline",
        body: "Failures rose from 1% to 9% over twenty minutes.",
        href: "/signals",
        readAt: input.read === true ? Date.now() : null,
        createdAt: Date.now(),
      });
    },
    async seedEvents(input) {
      const source = input.source ?? "stripe";
      const outcome = input.outcome ?? "success";
      const processingStatus = input.processingStatus ?? "pending";
      const lagMs = input.lagMs ?? 0;
      const spacingMs = input.spacingMs ?? 1;
      const processId = input.processId ?? null;
      const owner = input.organizationId ?? organizationId;
      const now = Date.now();

      for (let i = 0; i < input.count; i += 1) {
        const timestamp = now - i * spacingMs;
        const { event, created } = await events.insertIfAbsent({
          id: `evt_seed_${source}_${outcome}_${i}_${Math.random().toString(36).slice(2)}`,
          organizationId: owner,
          source,
          sourceEventId: `seed-${i}`,
          eventType: `${source}.seeded`,
          entityType: null,
          entityId: null,
          correlationId: null,
          timestamp,
          receivedAt: timestamp + lagMs,
          processId,
          outcome,
          severity: "info",
          durationMs: null,
          message: "seeded",
          payload: {},
          metadata: {},
          schemaVersion: 1,
          processingStatus,
          idempotencyKey: `seed-${source}-${outcome}-${i}-${Math.random()}`,
        });

        // Queued only when the caller named a process, so `drain()` evaluates
        // them the way ingestion would. Without this the events exist and no
        // detector ever sees them, which makes a delivery assertion vacuous.
        if (created && processId !== null) {
          await stream.publish({
            organizationId: owner,
            eventId: event.id,
            scopeKey: `process:${processId}`,
          });
        }
      }
    },
    seedIntegration(input) {
      integrations.seed({
        id: input.id,
        organizationId: input.organizationId ?? organizationId,
        name: input.name ?? "Checkout service",
        vendor: input.vendor ?? "checkout-service",
        category: "development",
        state: input.state ?? "connected",
        description: "Payment events from the checkout service.",
        externalId: input.externalId === undefined ? null : input.externalId,
        apiKeyId: input.apiKeyId === undefined ? "key_primary" : input.apiKeyId,
        settings: { region: "eu-west-1" },
        connectedAt: Date.now(),
        lastEventAt: input.lastEventAt === undefined ? null : input.lastEventAt,
        disconnectedAt: null,
        mappedProcessIds: [],
        authType: input.authType ?? "webhook_handover",
        createdAt: Date.now(),
      });
    },
    seedRecommendation(input) {
      recommendations.seed({
        id: input.id,
        organizationId: input.organizationId ?? organizationId,
        processConfigId: input.processConfigId ?? null,
        processName: "Checkout",
        title: input.title ?? "Raise the checkout connection pool",
        category: "capacity",
        status: input.status ?? "proposed",
        impact: "high",
        effort: "medium",
        risk: "medium",
        confidence: 0.78,
        improvementRange: [0.12, 0.26],
        problem: "Connection waits dominate checkout latency at peak.",
        reasoning: "Latency rises with concurrency while CPU stays flat.",
        proposedSolution: "Raise the pool ceiling and re-measure.",
        evidenceStatements: ["Pool saturation observed at 18:40 UTC."],
        evidenceSignalIds: input.evidenceSignalIds ?? [],
        estimatedSavings: { amount: 4200, currency: "EUR" },
        linkedSimulationId: null,
        steps: [
          { order: 1, title: "Raise the ceiling", detail: "Set max to 60.", owner: null, estimate: "1h" },
        ],
        risks: [
          {
            id: "rsk_1",
            statement: "The database may not absorb the extra connections.",
            likelihood: "medium",
            mitigation: "Raise in two steps and watch replica lag.",
          },
        ],
        projectedMetrics: [
          {
            key: "p95",
            label: "p95 latency",
            unit: "ms",
            current: 820,
            projected: 610,
            // Never absent: a projection without a band reads as a measurement.
            uncertainty: 70,
            polarity: "lower-is-better",
          },
        ],
        decisions: [],
        createdAt: Date.now(),
      });
    },
    configureProcess(config) {
      const owner = config.organizationId ?? organizationId;
      const displayName = config.displayName ?? config.scopeKey;

      processConfigs.seed({
        organizationId: owner,
        scopeKey: config.scopeKey,
        displayName,
        businessImpact: config.businessImpact ?? 0.5,
        slaTargetMs: config.slaTargetMs ?? null,
        costPerFailure: config.costPerFailure ?? null,
        currency: config.currency ?? "EUR",
        // Seeded processes use the platform default window unless a test says
        // otherwise — the long window is for provisioned CI scopes.
        detectionWindowMs: config.detectionWindowMs ?? null,
      });

      // Declaring a process configures it for detection *and* makes it visible
      // to the console. Seeding only one of the two would let a test pass
      // against a process the API cannot list.
      const slug = config.scopeKey.replace(/^process:/, "");
      processes.seed({
        id: `pcfg_${owner}_${slug}`,
        organizationId: owner,
        scopeKey: config.scopeKey,
        displayName,
        slug,
        description: config.description ?? null,
        domain: config.domain ?? null,
        ownerUserId: null,
        ownerTeam: config.ownerTeam ?? null,
        environment: "production",
        businessImpact: config.businessImpact ?? 0.5,
        slaTargetMs: config.slaTargetMs ?? null,
        costPerFailure: config.costPerFailure ?? null,
        currency: config.currency ?? "EUR",
        archivedAt: config.archived === true ? Date.now() : null,
        createdAt: Date.now(),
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
        // Verified by default so the suite is not gated on an inbox. Pass
        // `verified: false` for the tests that assert the verification door.
        emailVerifiedAt: options.verified === false ? null : Date.now(),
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
      if (result.status !== "authenticated") {
        throw new Error(`test user required MFA (${result.status}); harness.signIn expects a session`);
      }
      return { accessToken: result.accessToken, refreshToken: result.refreshToken };
    },
    async issueSession(userId: string, forOrganization?: string) {
      const org = forOrganization ?? organizationId;
      const membership = await users.findMembership(userId, org);
      if (!membership) throw new Error(`harness.issueSession: no membership for ${userId} in ${org}`);

      const now = Date.now() + clockOffset;
      const sessionId = ids.generate("ses");
      const refresh = tokens.issueRefreshToken();

      await sessions.create({
        id: sessionId,
        userId,
        organizationId: membership.organizationId,
        refreshTokenHash: refresh.hash,
        ip: "127.0.0.1",
        userAgent: "harness",
        createdAt: now,
        lastUsedAt: now,
        expiresAt: now + tokens.refreshTtlSeconds * 1000,
        revokedAt: null,
        rotatedToId: null,
        graceRefreshToken: null,
        graceExpiresAt: null,
      });

      return {
        accessToken: tokens.issueAccessToken({
          userId,
          organizationId: membership.organizationId,
          sessionId,
          role: membership.role,
          now,
        }),
        refreshToken: refresh.token,
      };
    },
    lastOutboundEmail() {
      const sender = app.get(EMAIL_SENDER) as { lastSent(): import("../src/ports").OutboundEmail | null };
      return sender.lastSent();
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
