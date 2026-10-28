-- Cross-tenant recovery for the embedded event consumer.
--
-- The API role (`insidemap_app` in production) has no BYPASSRLS and must not
-- set app.rls_bypass. Per-event work sets app.organization_id in the same
-- transaction as the query. The only privileged operations are these two
-- SECURITY DEFINER functions: a list of organization ids, and a count/age of
-- pending events. Both return no payloads. GRANT is PUBLIC so local roles and
-- the future insidemap_app can execute; revoke PUBLIC and grant only
-- insidemap_app if that role is created first.

CREATE OR REPLACE FUNCTION app_list_organization_ids()
RETURNS TABLE (id text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT o.id FROM public.organizations o ORDER BY o.id
$$;

CREATE OR REPLACE FUNCTION app_pending_event_backlog()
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

REVOKE ALL ON FUNCTION app_list_organization_ids() FROM PUBLIC;
REVOKE ALL ON FUNCTION app_pending_event_backlog() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_list_organization_ids() TO PUBLIC;
GRANT EXECUTE ON FUNCTION app_pending_event_backlog() TO PUBLIC;
