-- Phase 5 of the local-AI plan: structured AI interaction log.
--
-- Separate from `audit_log` so traces can expire on their own RGPD window
-- (`AI_INTERACTION_RETENTION_DAYS`) without touching the operator trail.
-- Prompts are stored as a SHA-256 plus a PII-redacted preview, never in the
-- clear.

CREATE TABLE "ai_interactions" (
    "id"               TEXT NOT NULL,
    "organizationId"   TEXT NOT NULL,
    "actorUserId"      TEXT,
    "actorApiKeyId"    TEXT,
    "surface"          TEXT NOT NULL,
    "action"           TEXT NOT NULL,
    "model"            TEXT,
    "promptHash"       TEXT NOT NULL,
    "promptPreview"    TEXT,
    "toolsCalled"      TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "outcome"          TEXT NOT NULL,
    "latencyMs"        INTEGER NOT NULL,
    "promptTokens"     INTEGER,
    "completionTokens" INTEGER,
    "injectionFlags"   TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "piiEntityTypes"   TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "requestId"        TEXT,
    "metadata"         JSONB NOT NULL DEFAULT '{}',
    "occurredAt"       BIGINT NOT NULL,

    CONSTRAINT "ai_interactions_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ai_interactions_org_recent" ON "ai_interactions"("organizationId", "occurredAt" DESC);
CREATE INDEX "ai_interactions_retention" ON "ai_interactions"("occurredAt");

ALTER TABLE "ai_interactions"
    ADD CONSTRAINT "ai_interactions_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "organizations"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

-- Same tenant isolation as the rest of the schema. The retention sweep uses
-- `app.rls_bypass = on` (see PrismaAiInteractionRepository.purgeOlderThan).
ALTER TABLE "ai_interactions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ai_interactions" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "ai_interactions";
CREATE POLICY tenant_isolation ON "ai_interactions"
  USING (app_row_visible("organizationId"))
  WITH CHECK (app_row_visible("organizationId"));
