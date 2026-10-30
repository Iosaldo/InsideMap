import { randomBytes } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";

/**
 * Live Postgres proof that actorType defaults to unknown (NULL) and that
 * ai_change_records is tenant-isolated with FORCE RLS. Skipped unless
 * GRANT_TEST_DATABASE_URL is set, matching the event-recovery grants spec.
 */

const databaseUrl = process.env.GRANT_TEST_DATABASE_URL;

describe.skipIf(!databaseUrl)("ai_change_records RLS and event actor default (Postgres)", () => {
  const owner = new Client({ connectionString: databaseUrl });
  const orgA = `org_ai_a_${randomBytes(4).toString("hex")}`;
  const orgB = `org_ai_b_${randomBytes(4).toString("hex")}`;
  const eventId = `evt_ai_${randomBytes(4).toString("hex")}`;
  const changeA = `aic_a_${randomBytes(4).toString("hex")}`;
  const changeB = `aic_b_${randomBytes(4).toString("hex")}`;

  beforeAll(async () => {
    await owner.connect();
    await owner.query("SELECT set_config('app.rls_bypass', 'on', false)");
    for (const [id, slug] of [
      [orgA, `ai-a-${orgA}`],
      [orgB, `ai-b-${orgB}`],
    ] as const) {
      await owner.query(
        `INSERT INTO public.organizations (id, name, slug, "createdAt", "updatedAt")
         VALUES ($1, $2, $3, NOW(), NOW())
         ON CONFLICT (id) DO NOTHING`,
        [id, slug, slug],
      );
    }
    await owner.query(
      `INSERT INTO public.events (
         id, "organizationId", source, "sourceEventId", "eventType",
         timestamp, "receivedAt", outcome, severity, message, payload, metadata,
         "processingStatus", "idempotencyKey"
       ) VALUES (
         $1, $2, 'github', $1, 'push',
         $3, $3, 'SUCCESS'::public."EventOutcome", 'INFO'::public."EventSeverity",
         'ai-default', '{}'::jsonb, '{}'::jsonb,
         'PENDING'::public."ProcessingStatus", $1
       )`,
      [eventId, orgA, Date.now()],
    );
    await owner.query(
      `INSERT INTO public.ai_change_records (
         id, "organizationId", source, repository, "prNumber", "actorType",
         "createdAt", "updatedAt"
       ) VALUES
         ($1, $2, 'github', 'acme/a', 1, 'AI_AGENT'::public."ActorType", NOW(), NOW()),
         ($3, $4, 'github', 'acme/b', 1, 'HUMAN'::public."ActorType", NOW(), NOW())`,
      [changeA, orgA, changeB, orgB],
    );
  }, 30_000);

  afterAll(async () => {
    try {
      await owner.query("SELECT set_config('app.rls_bypass', 'on', false)");
      await owner.query(`DELETE FROM public.ai_change_records WHERE id = ANY($1::text[])`, [
        [changeA, changeB],
      ]);
      await owner.query(`DELETE FROM public.events WHERE id = $1`, [eventId]);
      await owner.query(`DELETE FROM public.organizations WHERE id = ANY($1::text[])`, [
        [orgA, orgB],
      ]);
    } finally {
      await owner.end();
    }
  });

  it("leaves actorType NULL on existing rows, which is unknown not human", async () => {
    const { rows } = await owner.query<{ actorType: string | null }>(
      `SELECT "actorType" FROM public.events WHERE id = $1`,
      [eventId],
    );
    expect(rows[0]?.actorType).toBeNull();
  });

  it("returns no ai_change_records without app.organization_id", async () => {
    await owner.query("SELECT set_config('app.rls_bypass', 'off', false)");
    await owner.query("SELECT set_config('app.organization_id', '', false)");
    const { rows } = await owner.query(`SELECT id FROM public.ai_change_records`);
    expect(rows).toHaveLength(0);
  });

  it("does not let org A read org B's change records", async () => {
    await owner.query("SELECT set_config('app.rls_bypass', 'off', false)");
    await owner.query("SELECT set_config('app.organization_id', $1, false)", [orgA]);
    const { rows } = await owner.query<{ id: string }>(`SELECT id FROM public.ai_change_records`);
    expect(rows.map((row) => row.id)).toEqual([changeA]);
  });

  it("rejects an insert for another organisation via WITH CHECK", async () => {
    await owner.query("SELECT set_config('app.rls_bypass', 'off', false)");
    await owner.query("SELECT set_config('app.organization_id', $1, false)", [orgA]);
    await expect(
      owner.query(
        `INSERT INTO public.ai_change_records (
           id, "organizationId", source, repository, "prNumber", "actorType",
           "createdAt", "updatedAt"
         ) VALUES ($1, $2, 'github', 'acme/x', 9, 'UNKNOWN'::public."ActorType", NOW(), NOW())`,
        [`aic_x_${randomBytes(3).toString("hex")}`, orgB],
      ),
    ).rejects.toThrow();
  });
});
