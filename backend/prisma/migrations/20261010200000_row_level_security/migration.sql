-- Tenant isolation in the database, behind the API's WHERE clauses.
--
-- The connecting role must not be a superuser and must not have BYPASSRLS.
-- Those roles skip these policies even with FORCE ROW LEVEL SECURITY.
-- An empty app.organization_id matches no tenant row. app.rls_bypass = 'on'
-- is the explicit escape for a lookup that cannot name a tenant yet.

CREATE OR REPLACE FUNCTION app_row_visible(organization_id text) RETURNS boolean
LANGUAGE sql
STABLE
AS $$
  SELECT current_setting('app.rls_bypass', true) = 'on'
      OR (
        organization_id IS NOT NULL
        AND organization_id = NULLIF(current_setting('app.organization_id', true), '')
      );
$$;

-- Tables that carry organizationId.
DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'subscriptions',
    'entitlement_overrides',
    'api_keys',
    'process_configs',
    'events',
    'signals',
    'baselines',
    'detected_conditions',
    'process_nodes',
    'process_edges',
    'process_dependencies',
    'integrations',
    'integration_resources',
    'integration_syncs',
    'webhook_endpoints',
    'recommendations',
    'simulations',
    'notifications',
    'organization_settings'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', table_name);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (app_row_visible(%I)) WITH CHECK (app_row_visible(%I))',
      table_name,
      'organizationId',
      'organizationId'
    );
  END LOOP;
END $$;

ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE organizations FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON organizations;
CREATE POLICY tenant_isolation ON organizations
  USING (app_row_visible(id))
  WITH CHECK (app_row_visible(id));

-- A person can read their own memberships before an organization is chosen,
-- and a session can be found for that person across the organizations they belong to.
ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE memberships FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON memberships;
CREATE POLICY tenant_isolation ON memberships
  USING (
    app_row_visible("organizationId")
    OR "userId" = NULLIF(current_setting('app.user_id', true), '')
  )
  WITH CHECK (
    app_row_visible("organizationId")
    OR "userId" = NULLIF(current_setting('app.user_id', true), '')
  );

ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE sessions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON sessions;
CREATE POLICY tenant_isolation ON sessions
  USING (
    app_row_visible("organizationId")
    OR "userId" = NULLIF(current_setting('app.user_id', true), '')
  )
  WITH CHECK (
    app_row_visible("organizationId")
    OR "userId" = NULLIF(current_setting('app.user_id', true), '')
  );

-- Failed sign-in has no tenant. The insert is allowed only when the session
-- sets app.rls_audit_unscoped. Reads never return those rows to a tenant.
ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON audit_log;
CREATE POLICY tenant_isolation ON audit_log
  USING (app_row_visible("organizationId"))
  WITH CHECK (
    app_row_visible("organizationId")
    OR (
      "organizationId" IS NULL
      AND current_setting('app.rls_audit_unscoped', true) = 'on'
    )
  );

-- Child rows have no organizationId. Visibility follows the parent.
ALTER TABLE signal_evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE signal_evidence FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON signal_evidence;
CREATE POLICY tenant_isolation ON signal_evidence
  USING (
    EXISTS (
      SELECT 1 FROM signals parent
      WHERE parent.id = signal_evidence."signalId"
        AND app_row_visible(parent."organizationId")
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM signals parent
      WHERE parent.id = signal_evidence."signalId"
        AND app_row_visible(parent."organizationId")
    )
  );

ALTER TABLE signal_hypotheses ENABLE ROW LEVEL SECURITY;
ALTER TABLE signal_hypotheses FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON signal_hypotheses;
CREATE POLICY tenant_isolation ON signal_hypotheses
  USING (
    EXISTS (
      SELECT 1 FROM signals parent
      WHERE parent.id = signal_hypotheses."signalId"
        AND app_row_visible(parent."organizationId")
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM signals parent
      WHERE parent.id = signal_hypotheses."signalId"
        AND app_row_visible(parent."organizationId")
    )
  );

ALTER TABLE integration_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE integration_credentials FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON integration_credentials;
CREATE POLICY tenant_isolation ON integration_credentials
  USING (
    EXISTS (
      SELECT 1 FROM integrations parent
      WHERE parent.id = integration_credentials."integrationId"
        AND app_row_visible(parent."organizationId")
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM integrations parent
      WHERE parent.id = integration_credentials."integrationId"
        AND app_row_visible(parent."organizationId")
    )
  );

ALTER TABLE integration_processes ENABLE ROW LEVEL SECURITY;
ALTER TABLE integration_processes FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON integration_processes;
CREATE POLICY tenant_isolation ON integration_processes
  USING (
    EXISTS (
      SELECT 1 FROM integrations parent
      WHERE parent.id = integration_processes."integrationId"
        AND app_row_visible(parent."organizationId")
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM integrations parent
      WHERE parent.id = integration_processes."integrationId"
        AND app_row_visible(parent."organizationId")
    )
  );

DO $$
DECLARE
  table_name text;
  parent_key text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'recommendation_steps',
    'recommendation_risks',
    'recommendation_projected_metrics',
    'recommendation_decisions',
    'scenario_levers',
    'simulation_metrics',
    'simulation_node_outcomes'
  ]
  LOOP
    parent_key := CASE
      WHEN table_name LIKE 'recommendation_%' THEN 'recommendationId'
      ELSE 'simulationId'
    END;
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', table_name);
    IF table_name LIKE 'recommendation_%' THEN
      EXECUTE format(
        'CREATE POLICY tenant_isolation ON %I USING (EXISTS (SELECT 1 FROM recommendations parent WHERE parent.id = %I.%I AND app_row_visible(parent.%I))) WITH CHECK (EXISTS (SELECT 1 FROM recommendations parent WHERE parent.id = %I.%I AND app_row_visible(parent.%I)))',
        table_name, table_name, parent_key, 'organizationId',
        table_name, parent_key, 'organizationId'
      );
    ELSE
      EXECUTE format(
        'CREATE POLICY tenant_isolation ON %I USING (EXISTS (SELECT 1 FROM simulations parent WHERE parent.id = %I.%I AND app_row_visible(parent.%I))) WITH CHECK (EXISTS (SELECT 1 FROM simulations parent WHERE parent.id = %I.%I AND app_row_visible(parent.%I)))',
        table_name, table_name, parent_key, 'organizationId',
        table_name, parent_key, 'organizationId'
      );
    END IF;
  END LOOP;
END $$;

ALTER TABLE recommendation_signals ENABLE ROW LEVEL SECURITY;
ALTER TABLE recommendation_signals FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON recommendation_signals;
CREATE POLICY tenant_isolation ON recommendation_signals
  USING (
    EXISTS (
      SELECT 1 FROM recommendations parent
      WHERE parent.id = recommendation_signals."recommendationId"
        AND app_row_visible(parent."organizationId")
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM recommendations parent
      WHERE parent.id = recommendation_signals."recommendationId"
        AND app_row_visible(parent."organizationId")
    )
  );
