-- Additive actor classification on events.
--
-- Columns are nullable with no DEFAULT so existing rows stay NULL (unknown)
-- without rewriting the table. Application code treats NULL as unknown and
-- never as human. The events table already has FORCE RLS; new columns inherit
-- the existing tenant_isolation policy.

-- CreateEnum
CREATE TYPE "ActorType" AS ENUM ('HUMAN', 'AI_AGENT', 'AUTOMATION', 'UNKNOWN');

-- AlterTable
ALTER TABLE "events" ADD COLUMN "actorType" "ActorType",
ADD COLUMN "actorLogin" TEXT,
ADD COLUMN "aiAgentVendor" TEXT,
ADD COLUMN "aiAgentSessionId" TEXT;

-- CreateIndex
CREATE INDEX "events_org_actor_time" ON "events" ("organizationId", "actorType", "timestamp");
