import { randomBytes } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import request from "supertest";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";

import { AppConfigService } from "../../config/config.service";
import { PrismaEventRepository } from "./prisma.adapters";
import { createRlsPrisma, type PrismaService } from "./prisma.service";
import { EventWorkerService } from "../../modules/processing/event-worker.service";
import { RedisEventStream } from "../redis/redis-event-stream";
import type { RetentionService } from "../../modules/entitlements/retention.service";
import type { ProcessingService } from "../../modules/processing/processing.service";

/**
 * Live Postgres 17 proof for the SECURITY DEFINER recovery functions.
 *
 * Skipped unless GRANT_TEST_DATABASE_URL is set, so the in-memory suite stays
 * infrastructure-free. CI applies every Prisma migration first, then runs
 * this file against pgvector/pgvector:pg17.
 */

const databaseUrl = process.env.GRANT_TEST_DATABASE_URL;
const redisUrl = process.env.REDIS_URL;
const probeRole = "event_recovery_grant_probe";
const probePassword = "probe-only-local";

describe.skipIf(!databaseUrl)("event recovery SECURITY DEFINER grants (Postgres)", () => {
  const owner = new Client({ connectionString: databaseUrl });
  const orgId = `org_grant_${randomBytes(4).toString("hex")}`;
  const eventId = `evt_grant_${randomBytes(4).toString("hex")}`;
  const staleReceivedAt = Date.now() - 10 * 60_000;
  let app: INestApplication | undefined;
  let prisma: PrismaService | undefined;

  beforeAll(async () => {
    await owner.connect();
    await owner.query("SELECT set_config('app.rls_bypass', 'on', false)");
    await owner.query(`DROP ROLE IF EXISTS ${probeRole}`);
    await owner.query(
      `INSERT INTO public.organizations (id, name, slug, "createdAt", "updatedAt")
       VALUES ($1, 'grant-test', $2, NOW(), NOW())
       ON CONFLICT (id) DO NOTHING`,
      [orgId, `grant-test-${orgId}`],
    );
    await owner.query(
      `INSERT INTO public.events (
         id, "organizationId", source, "sourceEventId", "eventType",
         timestamp, "receivedAt", outcome, severity, message, payload, metadata,
         "processingStatus", "idempotencyKey"
       ) VALUES (
         $1, $2, 'github', $1, 'push',
         $3, $3, 'SUCCESS'::public."EventOutcome", 'INFO'::public."EventSeverity",
         'grant-test', '{}'::jsonb, '{}'::jsonb,
         'PENDING'::public."ProcessingStatus", $1
       )`,
      [eventId, orgId, staleReceivedAt],
    );

    const { rows: dbRows } = await owner.query<{ current_database: string }>(
      "SELECT current_database()",
    );
    const database = dbRows[0]!.current_database;
    await owner.query(`CREATE ROLE ${probeRole} LOGIN PASSWORD '${probePassword}' NOSUPERUSER NOBYPASSRLS`);
    await owner.query(`GRANT CONNECT ON DATABASE "${database.replaceAll('"', '""')}" TO ${probeRole}`);
    await owner.query(`GRANT USAGE ON SCHEMA public TO ${probeRole}`);
  }, 30_000);

  afterAll(async () => {
    if (app) await app.close();
    if (prisma) await prisma.$disconnect();
    try {
      const { rows: dbRows } = await owner.query<{ current_database: string }>(
        "SELECT current_database()",
      );
      const database = dbRows[0]!.current_database;
      await owner.query(`REVOKE ALL ON DATABASE "${database.replaceAll('"', '""')}" FROM ${probeRole}`);
      await owner.query(`REVOKE ALL ON SCHEMA public FROM ${probeRole}`);
      await owner.query(`DROP ROLE IF EXISTS ${probeRole}`);
    } catch {
      // Role may already be gone.
    }
    await owner.end();
  });

  it("pins search_path and grants EXECUTE only to the owner (not PUBLIC)", async () => {
    const { rows } = await owner.query<{
      proname: string;
      prosecdef: boolean;
      proconfig: string[] | null;
      execute_public: boolean;
      execute_owner: boolean;
    }>(
      `SELECT p.proname, p.prosecdef, p.proconfig,
              EXISTS (
                SELECT 1
                FROM aclexplode(COALESCE(p.proacl, acldefault('f'::"char", p.proowner))) a
                WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'
              ) AS execute_public,
              has_function_privilege(current_user, p.oid, 'execute') AS execute_owner
         FROM pg_catalog.pg_proc p
         JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.proname IN ('app_list_organization_ids', 'app_pending_event_backlog')
        ORDER BY p.proname`,
    );

    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.prosecdef).toBe(true);
      expect(row.proconfig?.join(",")).toMatch(/search_path=pg_catalog,\s*public/);
      expect(row.execute_owner).toBe(true);
      expect(row.execute_public).toBe(false);
    }

    const listed = await owner.query<{ id: string }>("SELECT id FROM public.app_list_organization_ids()");
    expect(listed.rows.some((row) => row.id === orgId)).toBe(true);

    const backlog = await owner.query<{ pending_count: string; oldest_received_at: string | null }>(
      "SELECT pending_count, oldest_received_at FROM public.app_pending_event_backlog()",
    );
    expect(Number(backlog.rows[0]?.pending_count)).toBeGreaterThanOrEqual(1);
  });

  it("denies EXECUTE to a login role that only has PUBLIC", async () => {
    const url = new URL(databaseUrl!);
    url.username = probeRole;
    url.password = probePassword;
    const probe = new Client({ connectionString: url.toString() });
    await probe.connect();
    try {
      await expect(probe.query("SELECT id FROM public.app_list_organization_ids()")).rejects.toThrow(
        /permission denied/,
      );
      await expect(
        probe.query("SELECT pending_count FROM public.app_pending_event_backlog()"),
      ).rejects.toThrow(/permission denied/);
    } finally {
      await probe.end();
    }
  });

  it("lets the owner run recovery (listStalePending / pendingBacklog)", async () => {
    const config = new AppConfigService({
      NODE_ENV: "test",
      PERSISTENCE_DRIVER: "postgres",
      STREAM_DRIVER: "memory",
      DATABASE_URL: databaseUrl,
      LOG_LEVEL: "fatal",
    });
    prisma = createRlsPrisma(config);
    await prisma.$connect();
    const repo = new PrismaEventRepository(prisma);

    const backlog = await repo.pendingBacklog();
    expect(backlog.pendingCount).toBeGreaterThanOrEqual(1);
    expect(backlog.oldestReceivedAt).not.toBeNull();

    const stale = await repo.listStalePending(Date.now() - 60_000, 16);
    expect(stale.some((row) => row.eventId === eventId && row.organizationId === orgId)).toBe(true);
  });

  it("serves /api/v1/health and /api/v1/health/ready with the pending backlog", async () => {
    process.env.NODE_ENV = "test";
    process.env.PERSISTENCE_DRIVER = "postgres";
    process.env.STREAM_DRIVER = redisUrl ? "redis" : "memory";
    process.env.DATABASE_URL = databaseUrl;
    process.env.DIRECT_URL = databaseUrl;
    process.env.LOG_LEVEL = "fatal";
    process.env.JWT_SECRET = "test-jwt-secret-0123456789abcdef0123";
    process.env.JWT_REFRESH_SECRET = "test-refresh-secret-0123456789abcdef";
    if (redisUrl) process.env.REDIS_URL = redisUrl;
    else delete process.env.REDIS_URL;

    const { AppModule } = await import("../../app.module");
    const { configureApp } = await import("../../bootstrap");
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule.forRoot()],
    }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app, app.get(AppConfigService));
    await app.init();

    const server = app.getHttpServer() as Parameters<typeof request>[0];

    const live = await request(server).get("/api/v1/health");
    expect(live.status).toBe(200);
    expect(live.body.status).toBe("ok");
    expect(live.body.queue.pendingEvents).toBeGreaterThanOrEqual(1);
    expect(live.body.dependencies.every((d: { status: string }) => d.status === "up")).toBe(true);

    const ready = await request(server).get("/api/v1/health/ready");
    expect(ready.status).toBe(200);
    expect(ready.body.status).toBe("ready");
    expect(ready.body.queue.pendingEvents).toBeGreaterThanOrEqual(1);
  }, 60_000);

  it.skipIf(!redisUrl)(
    "reclaims idle PEL entries and re-enqueues stale pending rows missing from the stream",
    async () => {
      const streamKey = `insightos:test:grants:${randomBytes(6).toString("hex")}`;
      const config = new AppConfigService({
        NODE_ENV: "test",
        PERSISTENCE_DRIVER: "postgres",
        STREAM_DRIVER: "redis",
        DATABASE_URL: databaseUrl,
        REDIS_URL: redisUrl,
        EVENT_STREAM_KEY: streamKey,
        EVENT_STREAM_GROUP: "grant-test-processors",
        EVENT_STREAM_CONSUMER_NAME: "alice",
        EVENT_STREAM_VISIBILITY_TIMEOUT_MS: "80",
        EVENT_STREAM_MAX_DELIVERIES: "5",
        EVENT_STREAM_BATCH_SIZE: "4",
        EVENT_STREAM_CONCURRENCY: "1",
        EVENT_STREAM_BLOCK_MS: "0",
        EVENT_WORKER_STALE_PENDING_MS: "60000",
        EVENT_WORKER_RECONCILE_BATCH: "16",
        LOG_LEVEL: "fatal",
      });

      const db = prisma ?? createRlsPrisma(config);
      if (!prisma) {
        await db.$connect();
        prisma = db;
      }
      const repo = new PrismaEventRepository(db);
      const stream = new RedisEventStream(config);
      await stream.onModuleInit();

      const queuedId = await stream.publish({
        organizationId: orgId,
        eventId: "evt-in-stream-only",
        scopeKey: "source:github",
      });
      const claimed = await stream.consume(8, 0);
      expect(claimed).toHaveLength(1);
      expect(claimed[0]!.id).toBe(queuedId);

      const worker = new EventWorkerService(
        { handle: async () => ({ evaluated: false, signalsWritten: 0, signalsResolved: 0 }) } as unknown as ProcessingService,
        config,
        stream,
        { sweep: async () => ({ organizations: 0, eventsDeleted: 0, signalsDeleted: 0 }) } as RetentionService,
        repo,
      );

      await new Promise((resolve) => setTimeout(resolve, 120));
      const result = await worker.reconcile(Date.now());
      expect(result.reclaimed).toBeGreaterThanOrEqual(1);
      expect(result.reenqueued).toBeGreaterThanOrEqual(1);

      await stream.acknowledge(queuedId);
      await stream.onModuleDestroy();
    },
    30_000,
  );
});
