-- Tenant isolation for Katta IA tables created after the original RLS
-- migration. rag_* and ml_predictions carry organizationId but were left
-- without ENABLE/FORCE RLS, so a missing application filter could return
-- another organisation's documents or predictions.
--
-- Same contract as 20261010200000_row_level_security: FORCE ROW LEVEL
-- SECURITY, policy tenant_isolation, visibility via app_row_visible().
-- rag_document_chunks denormalises organizationId (the retrieval query is
-- single-table); the policy still follows the parent source so a chunk
-- cannot be planted on another tenant's document.

DO $$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'rag_document_sources',
    'ml_predictions'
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

ALTER TABLE rag_document_chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE rag_document_chunks FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON rag_document_chunks;
CREATE POLICY tenant_isolation ON rag_document_chunks
  USING (
    app_row_visible("organizationId")
    AND EXISTS (
      SELECT 1 FROM rag_document_sources parent
      WHERE parent.id = rag_document_chunks."documentId"
        AND parent."organizationId" = rag_document_chunks."organizationId"
        AND app_row_visible(parent."organizationId")
    )
  )
  WITH CHECK (
    app_row_visible("organizationId")
    AND EXISTS (
      SELECT 1 FROM rag_document_sources parent
      WHERE parent.id = rag_document_chunks."documentId"
        AND parent."organizationId" = rag_document_chunks."organizationId"
        AND app_row_visible(parent."organizationId")
    )
  );
