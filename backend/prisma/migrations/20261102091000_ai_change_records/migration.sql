-- GitHub change chain (PR → review → merge → deploy).
--
-- ENABLE + FORCE RLS and tenant_isolation are applied in this same migration
-- so the table never exists without the organisation scope. No SECURITY DEFINER,
-- no rls_bypass.

-- CreateTable
CREATE TABLE "ai_change_records" (
    "id"                     TEXT NOT NULL,
    "organizationId"         TEXT NOT NULL,
    "source"                 TEXT NOT NULL DEFAULT 'github',
    "repository"             TEXT NOT NULL,
    "prNumber"               INTEGER NOT NULL,
    "actorType"              "ActorType" NOT NULL DEFAULT 'UNKNOWN',
    "actorLogin"             TEXT,
    "aiAgentVendor"          TEXT,
    "aiAgentSessionId"       TEXT,
    "baseRef"                TEXT,
    "headSha"                TEXT,
    "mergeCommitSha"         TEXT,
    "openedAt"               BIGINT,
    "firstReviewAt"          BIGINT,
    "firstHumanApprovalAt"   BIGINT,
    "humanReviewCount"       INTEGER NOT NULL DEFAULT 0,
    "mergedAt"               BIGINT,
    "mergedBy"               TEXT,
    "deployedAt"             BIGINT,
    "deployOutcome"          TEXT,
    "revertedAt"             BIGINT,
    "revertOfId"             TEXT,
    "linkedSignalIds"        TEXT[] DEFAULT ARRAY[]::TEXT[],
    "additions"              INTEGER,
    "deletions"              INTEGER,
    "changedFiles"           INTEGER,
    "changedFilePaths"       TEXT[] DEFAULT ARRAY[]::TEXT[],
    "followUpFixes"          JSONB NOT NULL DEFAULT '[]',
    "processId"              TEXT,
    "reviewEventsSubscribed" BOOLEAN NOT NULL DEFAULT false,
    "title"                  TEXT,
    "htmlUrl"                TEXT,
    "createdAt"              TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"              TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_change_records_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ai_changes_org_pr"
  ON "ai_change_records" ("organizationId", "source", "repository", "prNumber");

-- CreateIndex
CREATE INDEX "ai_changes_org_merged"
  ON "ai_change_records" ("organizationId", "mergedAt");

-- CreateIndex
CREATE INDEX "ai_changes_org_sha"
  ON "ai_change_records" ("organizationId", "mergeCommitSha");

-- CreateIndex
CREATE INDEX "ai_changes_org_process"
  ON "ai_change_records" ("organizationId", "processId", "openedAt");

-- AddForeignKey
ALTER TABLE "ai_change_records"
  ADD CONSTRAINT "ai_change_records_organizationId_fkey"
  FOREIGN KEY ("organizationId")
  REFERENCES "organizations"("id")
  ON DELETE CASCADE
  ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_change_records"
  ADD CONSTRAINT "ai_change_records_revertOfId_fkey"
  FOREIGN KEY ("revertOfId")
  REFERENCES "ai_change_records"("id")
  ON DELETE SET NULL
  ON UPDATE CASCADE;

-- The table must never be readable without a tenant. Same pattern as
-- 20261010200000_row_level_security: ENABLE, FORCE, tenant_isolation via
-- app_row_visible("organizationId").
ALTER TABLE "ai_change_records" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ai_change_records" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "ai_change_records";
CREATE POLICY tenant_isolation ON "ai_change_records"
  USING (app_row_visible("organizationId"))
  WITH CHECK (app_row_visible("organizationId"));
