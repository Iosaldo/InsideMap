-- Connector platform: how a row was connected, plus persisted resources and
-- sync jobs. Events stay on `events`; these tables are the job and the pick,
-- not a second evidence store.

CREATE TYPE "IntegrationAuthType" AS ENUM ('OAUTH', 'GITHUB_APP', 'API_KEY', 'CONNECTION', 'WEBHOOK_HANDOVER');
CREATE TYPE "IntegrationSyncKind" AS ENUM ('INITIAL', 'INCREMENTAL');
CREATE TYPE "IntegrationSyncStatus" AS ENUM ('PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED');

ALTER TABLE "integrations"
  ADD COLUMN "authType" "IntegrationAuthType" NOT NULL DEFAULT 'WEBHOOK_HANDOVER';

UPDATE "integrations" SET "authType" = 'OAUTH' WHERE "vendor" = 'github';

CREATE TABLE "integration_resources" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "integrationId" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "resourceType" TEXT NOT NULL DEFAULT 'resource',
    "name" TEXT NOT NULL,
    "selected" BOOLEAN NOT NULL DEFAULT false,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "integration_resources_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "integration_resources_integrationId_externalId_key" ON "integration_resources"("integrationId", "externalId");
CREATE INDEX "integration_resources_organizationId_integrationId_idx" ON "integration_resources"("organizationId", "integrationId");

ALTER TABLE "integration_resources"
  ADD CONSTRAINT "integration_resources_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "integration_resources"
  ADD CONSTRAINT "integration_resources_integrationId_fkey"
  FOREIGN KEY ("integrationId") REFERENCES "integrations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "integration_syncs" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "integrationId" TEXT NOT NULL,
    "kind" "IntegrationSyncKind" NOT NULL,
    "status" "IntegrationSyncStatus" NOT NULL DEFAULT 'PENDING',
    "cursor" TEXT,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "recordsProcessed" INTEGER NOT NULL DEFAULT 0,
    "recordsFailed" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "integration_syncs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "integration_syncs_organizationId_integrationId_createdAt_idx" ON "integration_syncs"("organizationId", "integrationId", "createdAt");
CREATE INDEX "integration_syncs_status_kind_idx" ON "integration_syncs"("status", "kind");

ALTER TABLE "integration_syncs"
  ADD CONSTRAINT "integration_syncs_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "integration_syncs"
  ADD CONSTRAINT "integration_syncs_integrationId_fkey"
  FOREIGN KEY ("integrationId") REFERENCES "integrations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
