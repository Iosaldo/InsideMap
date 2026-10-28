-- Cross-tenant recovery for the embedded event consumer.
--
-- The API role (`insidemap_app` in production) has no BYPASSRLS and must not
-- set app.rls_bypass. Per-event work sets app.organization_id in the same
-- transaction as the query. The only privileged operations are these two
-- SECURITY DEFINER functions: a list of organization ids, and a count/age of
-- pending events. Both return no payloads.
--
-- EXECUTE is not granted to PUBLIC, nor to Supabase's anon/authenticated.
-- The migration role (CURRENT_USER, the owner that also runs the API today)
-- can execute. insidemap_app is granted only when that role already exists.
-- Vanilla Postgres in CI has neither anon nor insidemap_app — the DO blocks
-- skip those REVOKE/GRANT statements.

CREATE OR REPLACE FUNCTION public.app_list_organization_ids()
RETURNS TABLE (id text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT o.id FROM public.organizations o ORDER BY o.id
$$;

CREATE OR REPLACE FUNCTION public.app_pending_event_backlog()
RETURNS TABLE (pending_count bigint, oldest_received_at bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT COUNT(*)::bigint,
         MIN(e."receivedAt")
  FROM public.events e
  WHERE e."processingStatus" = 'PENDING'::public."ProcessingStatus"
$$;

REVOKE ALL ON FUNCTION public.app_list_organization_ids() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.app_pending_event_backlog() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.app_list_organization_ids() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.app_pending_event_backlog() FROM PUBLIC;

DO $revoke_supabase_roles$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'anon') THEN
    REVOKE EXECUTE ON FUNCTION public.app_list_organization_ids() FROM anon;
    REVOKE EXECUTE ON FUNCTION public.app_pending_event_backlog() FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE EXECUTE ON FUNCTION public.app_list_organization_ids() FROM authenticated;
    REVOKE EXECUTE ON FUNCTION public.app_pending_event_backlog() FROM authenticated;
  END IF;
END
$revoke_supabase_roles$;

GRANT EXECUTE ON FUNCTION public.app_list_organization_ids() TO CURRENT_USER;
GRANT EXECUTE ON FUNCTION public.app_pending_event_backlog() TO CURRENT_USER;

DO $grant_app_role$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'insidemap_app') THEN
    GRANT EXECUTE ON FUNCTION public.app_list_organization_ids() TO insidemap_app;
    GRANT EXECUTE ON FUNCTION public.app_pending_event_backlog() TO insidemap_app;
  END IF;
END
$grant_app_role$;
