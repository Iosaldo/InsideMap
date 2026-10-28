-- Dedicated runtime role. The API must connect as this role (or any other
-- without superuser / BYPASSRLS); the existing tenant_isolation policies do
-- nothing for `postgres`, which has BYPASSRLS even with FORCE RLS.
--
-- Idempotent: CREATE is skipped when the role already exists, then attributes
-- are hardened. The password is NEVER set here — supply it out of band:
--
--   ALTER ROLE insidemap_app PASSWORD '<generated>';
--
-- DIRECT_URL (prisma migrate deploy) stays the schema owner (`postgres` on
-- Supabase). DATABASE_URL is this role. On the Supavisor pooler the username
-- is `insidemap_app.<project-ref>`; Postgres authenticates the role
-- `insidemap_app`. The suffix is tenant routing, not part of the role name.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'insidemap_app') THEN
    CREATE ROLE insidemap_app
      LOGIN
      NOINHERIT
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOREPLICATION
      NOBYPASSRLS;
  END IF;

  -- Harden even if the role was created by hand (and never set a password).
  BEGIN
    ALTER ROLE insidemap_app
      LOGIN
      NOINHERIT
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOREPLICATION
      NOBYPASSRLS;
  EXCEPTION
    WHEN insufficient_privilege THEN
      RAISE NOTICE 'insidemap_app exists but this user cannot ALTER ROLE attributes';
  END;
END
$$;

DO $$
BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO insidemap_app', current_database());
END
$$;

GRANT USAGE ON SCHEMA public TO insidemap_app;

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO insidemap_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO insidemap_app;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO insidemap_app;

-- Postgres has GRANT ON TYPE, not GRANT ON ALL TYPES IN SCHEMA. Enums (Plan,
-- RagDocumentStatus, …) and the vector base type all need USAGE.
DO $$
DECLARE
  t record;
BEGIN
  FOR t IN
    SELECT n.nspname AS schema_name, typ.typname AS type_name
    FROM pg_type typ
    JOIN pg_namespace n ON n.oid = typ.typnamespace
    WHERE n.nspname = 'public'
      AND typ.typelem = 0
      AND (
        typ.typtype IN ('e', 'd')
        OR typ.typname = 'vector'
      )
  LOOP
    EXECUTE format('GRANT USAGE ON TYPE %I.%I TO insidemap_app', t.schema_name, t.type_name);
  END LOOP;
END
$$;

-- Future objects created by the role that runs migrations (DIRECT_URL).
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO insidemap_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO insidemap_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT EXECUTE ON FUNCTIONS TO insidemap_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE ON TYPES TO insidemap_app;

-- pgvector: the type may live in public (this repo's migration) or in
-- Supabase's extensions schema. USAGE on the type is what lets the runtime
-- bind `$1::vector` and use `<=>`.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE t.typname = 'vector' AND n.nspname = 'public'
  ) THEN
    EXECUTE 'GRANT USAGE ON TYPE public.vector TO insidemap_app';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'extensions') THEN
    EXECUTE 'GRANT USAGE ON SCHEMA extensions TO insidemap_app';
    IF EXISTS (
      SELECT 1
      FROM pg_type t
      JOIN pg_namespace n ON n.oid = t.typnamespace
      WHERE t.typname = 'vector' AND n.nspname = 'extensions'
    ) THEN
      EXECUTE 'GRANT USAGE ON TYPE extensions.vector TO insidemap_app';
    END IF;
  END IF;
END
$$;

-- Event-recovery SECURITY DEFINER helpers (ids/counts only). PUBLIC execute
-- remains so local superuser connections keep working during rollout.
GRANT EXECUTE ON FUNCTION app_list_organization_ids() TO insidemap_app;
GRANT EXECUTE ON FUNCTION app_pending_event_backlog() TO insidemap_app;
