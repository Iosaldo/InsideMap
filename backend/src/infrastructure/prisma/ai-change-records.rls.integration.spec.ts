import { randomBytes } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";

/**
 * Live Postgres proof that actorType defaults to unknown (NULL) and that
 * ai_change_records is tenant-isolated with FORCE RLS. Skipped unless
 * GRANT_TEST_DATABASE_URL is set, matching the event-recovery grants spec.
 *
 * The migration user in CI is a superuser and would skip FORCE RLS, so the
 * policy tests run as a NOSUPERUSER NOBYPASSRLS role.
 */

const databaseUrl = process.env.GRANT_TEST_DATABASE_URL;
const probeRole = `ai_change_rls_${randomBytes(4).toString("hex")}`;
const probePassword = "probe-only-local";

describe.skipIf(!databaseUrl)("ai_change_records RLS and event actor default (Postgres)", () => {
  const owner = new Client({ connectionString: databaseUrl });
  let probe: Client | undefined;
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

    const { rows: dbRows } = await owner.query<{ current_database: string }>(
      "SELECT current_database()",
    );
    const database = dbRows[0]!.current_database;
    await owner.query(
      `CREATE ROLE ${probeRole} LOGIN PASSWORD '${probePassword}' NOSUPERUSER NOBYPASSRLS`,
    );
    await owner.query(
      `GRANT CONNECT ON DATABASE "${database.replaceAll('"', '""')}" TO ${probeRole}`,
    );
    await owner.query(`GRANT USAGE ON SCHEMA public TO ${probeRole}`);
    await owner.query(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.ai_change_records TO ${probeRole}`,
    );

    const url = new URL(databaseUrl!);
    url.username = probeRole;
    url.password = probePassword;
    probe = new Client({ connectionString: url.toString() });
    await probe.connect();
  }, 30_000);

  afterAll(async () => {
    if (probe) await probe.end();
    try {
      await owner.query("SELECT set_config('app.rls_bypass', 'on', false)");
      await owner.query(`DELETE FROM public.ai_change_records WHERE "organizationId" = ANY($1::text[])`, [
        [orgA, orgB],
      ]);
      await owner.query(`DELETE FROM public.events WHERE id = $1`, [eventId]);
      await owner.query(`DELETE FROM public.organizations WHERE id = ANY($1::text[])`, [
        [orgA, orgB],
      ]);
      const { rows: dbRows } = await owner.query<{ current_database: string }>(
        "SELECT current_database()",
      );
      const database = dbRows[0]!.current_database;
      await owner.query(
        `REVOKE ALL ON TABLE public.ai_change_records FROM ${probeRole}`,
      );
      await owner.query(`REVOKE ALL ON SCHEMA public FROM ${probeRole}`);
      await owner.query(
        `REVOKE ALL ON DATABASE "${database.replaceAll('"', '""')}" FROM ${probeRole}`,
      );
      await owner.query(`DROP ROLE IF EXISTS ${probeRole}`);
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
    await probe!.query("SELECT set_config('app.rls_bypass', 'off', false)");
    await probe!.query("SELECT set_config('app.organization_id', '', false)");
    const { rows } = await probe!.query(`SELECT id FROM public.ai_change_records`);
    expect(rows).toHaveLength(0);
  });

  it("does not let org A read org B's change records", async () => {
    await probe!.query("SELECT set_config('app.rls_bypass', 'off', false)");
    await probe!.query("SELECT set_config('app.organization_id', $1, false)", [orgA]);
    const { rows } = await probe!.query<{ id: string }>(`SELECT id FROM public.ai_change_records`);
    expect(rows.map((row) => row.id)).toEqual([changeA]);
  });

  it("rejects an insert for another organisation via WITH CHECK", async () => {
    await probe!.query("SELECT set_config('app.rls_bypass', 'off', false)");
    await probe!.query("SELECT set_config('app.organization_id', $1, false)", [orgA]);
    await expect(
      probe!.query(
        `INSERT INTO public.ai_change_records (
           id, "organizationId", source, repository, "prNumber", "actorType",
           "createdAt", "updatedAt"
         ) VALUES ($1, $2, 'github', 'acme/x', 9, 'UNKNOWN'::public."ActorType", NOW(), NOW())`,
        [`aic_x_${randomBytes(3).toString("hex")}`, orgB],
      ),
    ).rejects.toThrow();
  });
});
