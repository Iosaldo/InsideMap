import { randomBytes } from "node:crypto";

import { PrismaClient, type Prisma } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  PrismaEventRepository,
  PrismaMlPredictionRepository,
  PrismaRagDocumentRepository,
} from "./prisma.adapters";
import { enableRls, runWithRls } from "./rls-context";
import type { PrismaService } from "./prisma.service";

/**
 * Live Postgres proof that tenant isolation holds for rag_* and
 * ml_predictions when the connecting role has no BYPASSRLS.
 *
 * Skipped when `DATABASE_URL` is unset so `npm test` stays
 * infrastructure-free. CI sets it against pgvector Postgres after
 * `prisma migrate deploy`.
 *
 * `DATABASE_URL` here is the schema owner (superuser / BYPASSRLS) used to
 * seed and to `ALTER ROLE`. The suite then opens a second client as
 * `insidemap_app` with a password that never leaves this process.
 */

const ownerUrl = process.env.DATABASE_URL;

describe.skipIf(!ownerUrl)("RLS tenant isolation as insidemap_app", () => {
  const suffix = randomBytes(6).toString("hex");
  const orgA = `org_rls_a_${suffix}`;
  const orgB = `org_rls_b_${suffix}`;
  const password = `rls_test_${randomBytes(16).toString("hex")}`;

  let owner: PrismaClient;
  let app: PrismaClient;
  let rag: PrismaRagDocumentRepository;
  let ml: PrismaMlPredictionRepository;
  let events: PrismaEventRepository;

  beforeAll(async () => {
    owner = new PrismaClient({ datasources: { db: { url: ownerUrl } } });
    await owner.$connect();

    const me = await owner.$queryRaw<Array<{ current_user: string; rolsuper: boolean; rolbypassrls: boolean }>>`
      SELECT current_user,
             rolsuper,
             rolbypassrls
        FROM pg_roles
       WHERE rolname = current_user
    `;
    expect(me[0]?.rolsuper || me[0]?.rolbypassrls).toBe(true);

    const role = await owner.$queryRaw<Array<{ rolname: string }>>`
      SELECT rolname FROM pg_roles WHERE rolname = 'insidemap_app'
    `;
    expect(role.length, "run prisma migrate deploy before this suite").toBe(1);

    await owner.$executeRawUnsafe(`ALTER ROLE insidemap_app PASSWORD '${password}'`);

    const appUrl = withRole(ownerUrl!, "insidemap_app", password);
    app = enableRls(
      new PrismaClient({
        datasources: { db: { url: appUrl } },
      }),
    );
    await app.$connect();

    const appRole = await app.$queryRaw<
      Array<{ current_user: string; rolsuper: boolean; rolbypassrls: boolean }>
    >`
      SELECT current_user,
             rolsuper,
             rolbypassrls
        FROM pg_roles
       WHERE rolname = current_user
    `;
    expect(appRole[0]).toMatchObject({
      current_user: "insidemap_app",
      rolsuper: false,
      rolbypassrls: false,
    });

    await seedTenants(owner, orgA, orgB);

    const asService = app as unknown as PrismaService;
    rag = new PrismaRagDocumentRepository(asService);
    ml = new PrismaMlPredictionRepository(asService);
    events = new PrismaEventRepository(asService);
  }, 30_000);

  afterAll(async () => {
    if (owner) {
      await owner.organization.deleteMany({
        where: { id: { in: [orgA, orgB] } },
      });
      await owner.$disconnect();
    }
    if (app) await app.$disconnect();
  });

  it("enables and forces RLS on rag_* and ml_predictions", async () => {
    const rows = await owner.$queryRaw<
      Array<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>
    >`
      SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public'
         AND c.relname IN ('rag_document_sources', 'rag_document_chunks', 'ml_predictions')
       ORDER BY c.relname
    `;
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row.relrowsecurity, row.relname).toBe(true);
      expect(row.relforcerowsecurity, row.relname).toBe(true);
    }

    const policies = await owner.$queryRaw<Array<{ tablename: string; policyname: string }>>`
      SELECT tablename, policyname
        FROM pg_policies
       WHERE schemaname = 'public'
         AND tablename IN ('rag_document_sources', 'rag_document_chunks', 'ml_predictions')
    `;
    expect(policies.map((p) => p.policyname)).toEqual([
      "tenant_isolation",
      "tenant_isolation",
      "tenant_isolation",
    ]);
  });

  it("lets the correct org read its own rag and ml rows", async () => {
    await runWithRls({ organizationId: orgA }, async () => {
      const sources = await app.ragDocumentSource.findMany();
      const chunks = await app.ragDocumentChunk.findMany();
      const predictions = await app.mlPrediction.findMany();
      expect(sources.map((row) => row.id)).toEqual([`doc_${orgA}`]);
      expect(chunks.map((row) => row.id)).toEqual([`chk_${orgA}`]);
      expect(predictions.map((row) => row.id)).toEqual([`mlp_${orgA}`]);
    });
  });

  it("hides org B rag and ml rows from org A (read and write)", async () => {
    await runWithRls({ organizationId: orgA }, async () => {
      expect(await app.ragDocumentSource.findMany({ where: { organizationId: orgB } })).toEqual([]);
      expect(await app.ragDocumentChunk.findMany({ where: { organizationId: orgB } })).toEqual([]);
      expect(await app.mlPrediction.findMany({ where: { organizationId: orgB } })).toEqual([]);

      expect(
        await app.ragDocumentSource.updateMany({
          where: { id: `doc_${orgB}` },
          data: { title: "stolen" },
        }),
      ).toMatchObject({ count: 0 });
      expect(
        await app.mlPrediction.deleteMany({ where: { id: `mlp_${orgB}` } }),
      ).toMatchObject({ count: 0 });
    });

    const stillB = await owner.ragDocumentSource.findUnique({ where: { id: `doc_${orgB}` } });
    expect(stillB?.title).toBe("org B runbook");
    expect(await owner.mlPrediction.findUnique({ where: { id: `mlp_${orgB}` } })).not.toBeNull();
  });

  it("rejects an insert whose organizationId is another tenant", async () => {
    await runWithRls({ organizationId: orgA }, async () => {
      await expect(
        app.ragDocumentSource.create({
          data: {
            id: `doc_cross_${suffix}`,
            organizationId: orgB,
            title: "planted",
            mimeType: "text/plain",
            byteSize: 4,
            contentHash: `cross-${suffix}`,
            embeddingModel: "test-model",
            embeddingDim: 1024,
            updatedAt: new Date(),
          },
        }),
      ).rejects.toThrow(/row-level security|P2010|42501/i);

      await expect(
        app.mlPrediction.create({
          data: {
            id: `mlp_cross_${suffix}`,
            organizationId: orgB,
            kind: "SLA_RISK",
            computedAt: BigInt(Date.now()),
            payload: {},
            modelName: "x",
            modelVersion: "1",
            modelFramework: "test",
            dataFingerprint: "x",
            summary: "planted",
          },
        }),
      ).rejects.toThrow(/row-level security|P2010|42501/i);
    });
  });

  it("sees nothing when the session has no tenant context", async () => {
    expect(await app.ragDocumentSource.findMany()).toEqual([]);
    expect(await app.ragDocumentChunk.findMany()).toEqual([]);
    expect(await app.mlPrediction.findMany()).toEqual([]);
    expect(await app.event.findMany()).toEqual([]);
    expect(await app.organization.findMany()).toEqual([]);
  });

  it("keeps the event pipeline working for the scoped tenant", async () => {
    await runWithRls({ organizationId: orgA }, async () => {
      const written = await events.insertIfAbsent({
        id: `evt_new_${orgA}`,
        organizationId: orgA,
        source: "checkout-service",
        sourceEventId: `src-${suffix}`,
        eventType: "checkout.payment.completed",
        entityType: "order",
        entityId: "ord_1",
        correlationId: null,
        processId: "checkout",
        timestamp: Date.now(),
        receivedAt: Date.now(),
        outcome: "success",
        severity: "info",
        durationMs: 12,
        message: "ok",
        payload: {},
        metadata: {},
        schemaVersion: 1,
        processingStatus: "processed",
        idempotencyKey: `idem-${suffix}`,
      });
      expect(written.created).toBe(true);

      const found = await events.findById(orgA, `evt_new_${orgA}`);
      expect(found?.id).toBe(`evt_new_${orgA}`);
      expect(await events.findById(orgB, `evt_seed_${orgB}`)).toBeNull();
    });

    await runWithRls({ organizationId: orgB }, async () => {
      expect(await events.findById(orgB, `evt_seed_${orgB}`)).not.toBeNull();
      expect(await events.findById(orgA, `evt_new_${orgA}`)).toBeNull();
    });
  });

  it("scopes RAG search and ML list to the calling organisation", async () => {
    await runWithRls({ organizationId: orgA }, async () => {
      const hits = await rag.search({
        organizationId: orgA,
        embedding: embedding(1),
        text: "runbook",
        embeddingModel: "test-model",
        topK: 10,
        vectorWeight: 0.7,
      });
      expect(hits.map((hit) => hit.documentId)).toEqual([`doc_${orgA}`]);
      expect(hits.some((hit) => hit.documentId === `doc_${orgB}`)).toBe(false);

      const listed = await ml.list({ organizationId: orgA, limit: 10 });
      expect(listed.map((row) => row.id)).toEqual([`mlp_${orgA}`]);
    });
  });

  it("still honours app.rls_bypass so existing unscoped lookups keep working", async () => {
    await runWithRls({ bypass: true }, async () => {
      const ids = (await app.ragDocumentSource.findMany({ select: { organizationId: true } })).map(
        (row) => row.organizationId,
      );
      expect(ids).toEqual(expect.arrayContaining([orgA, orgB]));
    });
  });
});

function withRole(url: string, user: string, password: string): string {
  const parsed = new URL(url);
  parsed.username = user;
  parsed.password = password;
  return parsed.toString();
}

function embedding(seed: number): number[] {
  const values = new Array<number>(1024).fill(0);
  values[0] = seed;
  return values;
}

function vectorLiteral(values: readonly number[]): string {
  return `[${values.join(",")}]`;
}

async function seedTenants(owner: PrismaClient, orgA: string, orgB: string): Promise<void> {
  const now = Date.now();
  for (const [id, name] of [
    [orgA, "Tenant A"],
    [orgB, "Tenant B"],
  ] as const) {
    await owner.organization.create({
      data: {
        id,
        name,
        slug: id,
        plan: "FREE",
        region: "eu-west-1",
      },
    });
    await owner.ragDocumentSource.create({
      data: {
        id: `doc_${id}`,
        organizationId: id,
        title: id === orgA ? "org A runbook" : "org B runbook",
        mimeType: "text/plain",
        byteSize: 32,
        contentHash: `hash-${id}`,
        embeddingModel: "test-model",
        embeddingDim: 1024,
        status: "READY",
        chunkCount: 1,
        updatedAt: new Date(),
      },
    });
    const literal = vectorLiteral(embedding(id === orgA ? 1 : 2));
    await owner.$executeRaw`
      INSERT INTO "rag_document_chunks" (
        "id", "documentId", "organizationId", "chunkIndex", "content",
        "tokenCount", "embedding", "embeddingModel", "metadata", "createdAt"
      ) VALUES (
        ${`chk_${id}`},
        ${`doc_${id}`},
        ${id},
        0,
        ${id === orgA ? "org A runbook body" : "org B secret sop"},
        8,
        ${literal}::vector,
        ${"test-model"},
        ${{ source: id } as unknown as Prisma.InputJsonValue}::jsonb,
        CURRENT_TIMESTAMP
      )
    `;
    await owner.mlPrediction.create({
      data: {
        id: `mlp_${id}`,
        organizationId: id,
        processId: "checkout",
        kind: "SLA_RISK",
        computedAt: BigInt(now),
        payload: { risk: id === orgA ? 0.1 : 0.9 },
        modelName: "sla-risk",
        modelVersion: "1",
        modelFramework: "lightgbm",
        dataFingerprint: `fp-${id}`,
        summary: id === orgA ? "low risk" : "high risk",
      },
    });
    await owner.event.create({
      data: {
        id: `evt_seed_${id}`,
        organizationId: id,
        source: "checkout-service",
        sourceEventId: `seed-${id}`,
        eventType: "checkout.seed",
        timestamp: BigInt(now),
        receivedAt: BigInt(now),
        outcome: "SUCCESS",
        severity: "INFO",
        message: "seed",
        payload: {},
        metadata: {},
        idempotencyKey: `seed-${id}`,
        processingStatus: "PROCESSED",
      },
    });
  }
}
