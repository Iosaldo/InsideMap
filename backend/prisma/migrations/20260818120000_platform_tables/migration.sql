-- CreateEnum
CREATE TYPE "Role" AS ENUM ('OWNER', 'ADMIN', 'OPERATOR', 'ANALYST', 'VIEWER');

-- CreateEnum
CREATE TYPE "UserStatus" AS ENUM ('ACTIVE', 'INVITED', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "Environment" AS ENUM ('PRODUCTION', 'STAGING', 'DEVELOPMENT');

-- CreateEnum
CREATE TYPE "ProcessStage" AS ENUM ('INGEST', 'VALIDATE', 'AUTHORIZE', 'EXECUTE', 'SETTLE', 'NOTIFY', 'COMPLETE');

-- CreateEnum
CREATE TYPE "DependencyKind" AS ENUM ('DATABASE', 'EXTERNAL_API', 'INTERNAL_SERVICE', 'QUEUE', 'CACHE');

-- CreateEnum
CREATE TYPE "IntegrationCategory" AS ENUM ('DEVELOPMENT', 'COMMUNICATION', 'PAYMENTS', 'DATABASES', 'CLOUD', 'PRODUCTIVITY');

-- CreateEnum
CREATE TYPE "IntegrationState" AS ENUM ('CONNECTED', 'DEGRADED', 'ERROR', 'DISCONNECTED');

-- CreateEnum
CREATE TYPE "WebhookState" AS ENUM ('ACTIVE', 'PAUSED', 'FAILING');

-- CreateEnum
CREATE TYPE "RecommendationStatus" AS ENUM ('PROPOSED', 'UNDER_REVIEW', 'APPROVED', 'REJECTED', 'IMPLEMENTED');

-- CreateEnum
CREATE TYPE "EffortLevel" AS ENUM ('LOW', 'MEDIUM', 'HIGH');

-- CreateEnum
CREATE TYPE "ImpactLevel" AS ENUM ('LOW', 'MEDIUM', 'HIGH');

-- CreateEnum
CREATE TYPE "RiskLevel" AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL');

-- CreateEnum
CREATE TYPE "DecisionAction" AS ENUM ('APPROVED', 'REJECTED', 'REVIEW_REQUESTED', 'COMMENTED');

-- CreateEnum
CREATE TYPE "MetricPolarity" AS ENUM ('HIGHER_IS_BETTER', 'LOWER_IS_BETTER', 'NEUTRAL');

-- CreateEnum
CREATE TYPE "SimulationStatus" AS ENUM ('DRAFT', 'QUEUED', 'RUNNING', 'COMPLETE', 'FAILED');

-- CreateEnum
CREATE TYPE "ScenarioLeverKind" AS ENUM ('TRAFFIC_MULTIPLIER', 'DISABLE_DEPENDENCY', 'CAPACITY_CHANGE', 'SLA_TARGET', 'REMOVE_STEP', 'ASYNC_QUEUE', 'RETRY_POLICY');

-- CreateEnum
CREATE TYPE "VerdictLevel" AS ENUM ('FAVOURABLE', 'MIXED', 'UNFAVOURABLE');

-- CreateEnum
CREATE TYPE "AuditStatus" AS ENUM ('SUCCESS', 'FAILURE', 'DENIED');

-- CreateEnum
CREATE TYPE "NotificationKind" AS ENUM ('CRITICAL_SIGNAL', 'RECOMMENDATION', 'SIMULATION_COMPLETE', 'INTEGRATION_FAILURE', 'SLA_RISK', 'SYSTEM_ALERT');

-- AlterTable
ALTER TABLE "api_keys" ADD COLUMN     "createdByUserId" TEXT;

-- AlterTable
--
-- `slug` and `updatedAt` are NOT NULL in the model but the table may already
-- hold rows, so they are added nullable, backfilled, and only then constrained.
-- The generated one-shot `ADD COLUMN ... NOT NULL` aborts the migration on any
-- non-empty deployment, which is precisely the environment that matters.
ALTER TABLE "process_configs" ADD COLUMN     "archivedAt" TIMESTAMP(3),
ADD COLUMN     "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "description" TEXT,
ADD COLUMN     "domain" TEXT,
ADD COLUMN     "environment" "Environment" NOT NULL DEFAULT 'PRODUCTION',
ADD COLUMN     "ownerTeam" TEXT,
ADD COLUMN     "ownerUserId" TEXT,
ADD COLUMN     "slug" TEXT,
ADD COLUMN     "updatedAt" TIMESTAMP(3);

-- Backfill: the slug is the series key without its `process:` prefix, which is
-- what the console already uses in URLs. Non-URL characters collapse to `-`.
UPDATE "process_configs"
   SET "slug" = regexp_replace(lower(regexp_replace("scopeKey", '^process:', '')), '[^a-z0-9]+', '-', 'g')
 WHERE "slug" IS NULL;

-- Any collision the backfill produced (two scope keys differing only in
-- punctuation) is broken by appending the id, so the unique index below holds.
UPDATE "process_configs" p
   SET "slug" = p."slug" || '-' || p."id"
  FROM (
        SELECT "organizationId", "slug"
          FROM "process_configs"
         GROUP BY "organizationId", "slug"
        HAVING count(*) > 1
       ) d
 WHERE p."organizationId" = d."organizationId" AND p."slug" = d."slug";

UPDATE "process_configs" SET "updatedAt" = CURRENT_TIMESTAMP WHERE "updatedAt" IS NULL;

ALTER TABLE "process_configs" ALTER COLUMN "slug" SET NOT NULL,
ALTER COLUMN "updatedAt" SET NOT NULL;

-- CreateTable
CREATE TABLE "users" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "avatarTone" INTEGER NOT NULL DEFAULT 0,
    "mfaEnabled" BOOLEAN NOT NULL DEFAULT false,
    "status" "UserStatus" NOT NULL DEFAULT 'ACTIVE',
    "lastActiveAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "memberships" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" "Role" NOT NULL DEFAULT 'VIEWER',
    "team" TEXT,
    "status" "UserStatus" NOT NULL DEFAULT 'ACTIVE',
    "invitedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "joinedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "memberships_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sessions" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "refreshTokenHash" TEXT NOT NULL,
    "userAgent" TEXT,
    "ip" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "rotatedToId" TEXT,

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "process_nodes" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "processConfigId" TEXT NOT NULL,
    "nodeKey" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "stage" "ProcessStage" NOT NULL,
    "scopeKey" TEXT,
    "positionX" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "positionY" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "width" INTEGER NOT NULL DEFAULT 220,
    "height" INTEGER NOT NULL DEFAULT 96,
    "external" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "process_nodes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "process_edges" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "processConfigId" TEXT NOT NULL,
    "edgeKey" TEXT NOT NULL,
    "sourceNodeKey" TEXT NOT NULL,
    "targetNodeKey" TEXT NOT NULL,
    "label" TEXT,
    "branchShare" DOUBLE PRECISION,

    CONSTRAINT "process_edges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "process_dependencies" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "processConfigId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "DependencyKind" NOT NULL,
    "reference" TEXT,

    CONSTRAINT "process_dependencies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "integrations" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "vendor" TEXT NOT NULL,
    "category" "IntegrationCategory" NOT NULL,
    "state" "IntegrationState" NOT NULL DEFAULT 'DISCONNECTED',
    "description" TEXT,
    "externalId" TEXT,
    "apiKeyId" TEXT,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "connectedAt" TIMESTAMP(3),
    "lastEventAt" BIGINT,
    "disconnectedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "integrations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "integration_processes" (
    "integrationId" TEXT NOT NULL,
    "processConfigId" TEXT NOT NULL,

    CONSTRAINT "integration_processes_pkey" PRIMARY KEY ("integrationId","processConfigId")
);

-- CreateTable
CREATE TABLE "webhook_endpoints" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "secret" TEXT NOT NULL,
    "events" TEXT[],
    "state" "WebhookState" NOT NULL DEFAULT 'ACTIVE',
    "lastDeliveryAt" BIGINT,
    "deliverySuccess" INTEGER NOT NULL DEFAULT 0,
    "deliveryFailure" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "webhook_endpoints_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recommendations" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "processConfigId" TEXT,
    "title" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "status" "RecommendationStatus" NOT NULL DEFAULT 'PROPOSED',
    "impact" "ImpactLevel" NOT NULL,
    "effort" "EffortLevel" NOT NULL,
    "risk" "RiskLevel" NOT NULL,
    "confidence" DOUBLE PRECISION NOT NULL,
    "improvementLow" DOUBLE PRECISION NOT NULL,
    "improvementHigh" DOUBLE PRECISION NOT NULL,
    "problem" TEXT NOT NULL,
    "reasoning" TEXT NOT NULL,
    "proposedSolution" TEXT NOT NULL,
    "evidenceStatements" TEXT[],
    "estimatedSavings" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "savingsCurrency" TEXT NOT NULL DEFAULT 'EUR',
    "linkedSimulationId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "recommendations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recommendation_steps" (
    "id" TEXT NOT NULL,
    "recommendationId" TEXT NOT NULL,
    "order" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "detail" TEXT NOT NULL,
    "owner" TEXT,
    "estimate" TEXT,

    CONSTRAINT "recommendation_steps_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recommendation_risks" (
    "id" TEXT NOT NULL,
    "recommendationId" TEXT NOT NULL,
    "statement" TEXT NOT NULL,
    "likelihood" "RiskLevel" NOT NULL,
    "mitigation" TEXT NOT NULL,

    CONSTRAINT "recommendation_risks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recommendation_projected_metrics" (
    "id" TEXT NOT NULL,
    "recommendationId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "unit" TEXT NOT NULL,
    "current" DOUBLE PRECISION NOT NULL,
    "projected" DOUBLE PRECISION NOT NULL,
    "uncertainty" DOUBLE PRECISION NOT NULL,
    "polarity" "MetricPolarity" NOT NULL,

    CONSTRAINT "recommendation_projected_metrics_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recommendation_decisions" (
    "id" TEXT NOT NULL,
    "recommendationId" TEXT NOT NULL,
    "actorUserId" TEXT,
    "actorName" TEXT NOT NULL,
    "action" "DecisionAction" NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "recommendation_decisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recommendation_signals" (
    "recommendationId" TEXT NOT NULL,
    "signalId" TEXT NOT NULL,

    CONSTRAINT "recommendation_signals_pkey" PRIMARY KEY ("recommendationId","signalId")
);

-- CreateTable
CREATE TABLE "simulations" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "processConfigId" TEXT,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "status" "SimulationStatus" NOT NULL DEFAULT 'DRAFT',
    "createdByUserId" TEXT,
    "createdByName" TEXT NOT NULL,
    "queuedAt" BIGINT,
    "startedAt" BIGINT,
    "completedAt" BIGINT,
    "runtimeSeconds" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "verdict" TEXT,
    "verdictLevel" "VerdictLevel",
    "confidence" DOUBLE PRECISION,
    "assumptions" TEXT[],
    "baselineSeries" JSONB NOT NULL DEFAULT '[]',
    "simulatedSeries" JSONB NOT NULL DEFAULT '[]',
    "failureReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "simulations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scenario_levers" (
    "id" TEXT NOT NULL,
    "simulationId" TEXT NOT NULL,
    "kind" "ScenarioLeverKind" NOT NULL,
    "label" TEXT NOT NULL,
    "description" TEXT,
    "value" DOUBLE PRECISION,
    "minValue" DOUBLE PRECISION,
    "maxValue" DOUBLE PRECISION,
    "step" DOUBLE PRECISION,
    "unit" TEXT,
    "target" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "scenario_levers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "simulation_metrics" (
    "id" TEXT NOT NULL,
    "simulationId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "unit" TEXT NOT NULL,
    "baseline" DOUBLE PRECISION NOT NULL,
    "simulated" DOUBLE PRECISION NOT NULL,
    "uncertainty" DOUBLE PRECISION NOT NULL,
    "polarity" "MetricPolarity" NOT NULL,

    CONSTRAINT "simulation_metrics_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "simulation_node_outcomes" (
    "id" TEXT NOT NULL,
    "simulationId" TEXT NOT NULL,
    "nodeKey" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "baselineLatencyMs" DOUBLE PRECISION NOT NULL,
    "simulatedLatencyMs" DOUBLE PRECISION NOT NULL,
    "saturation" DOUBLE PRECISION NOT NULL,
    "becomesBottleneck" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "simulation_node_outcomes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_log" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT,
    "actorUserId" TEXT,
    "actorApiKeyId" TEXT,
    "actorEmail" TEXT,
    "actorName" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "resourceType" TEXT NOT NULL,
    "resourceId" TEXT,
    "status" "AuditStatus" NOT NULL,
    "ip" TEXT,
    "location" TEXT,
    "userAgent" TEXT,
    "requestId" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "occurredAt" BIGINT NOT NULL,

    CONSTRAINT "audit_log_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "userId" TEXT,
    "kind" "NotificationKind" NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "href" TEXT NOT NULL,
    "resourceType" TEXT,
    "resourceId" TEXT,
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "organization_settings" (
    "organizationId" TEXT NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'UTC',
    "defaultCurrency" TEXT NOT NULL DEFAULT 'EUR',
    "eventRetentionDays" INTEGER NOT NULL DEFAULT 90,
    "signalRetentionDays" INTEGER NOT NULL DEFAULT 365,
    "alertMinimumSeverity" "SignalSeverity" NOT NULL DEFAULT 'HIGH',
    "requireMfa" BOOLEAN NOT NULL DEFAULT false,
    "sessionIdleMinutes" INTEGER NOT NULL DEFAULT 720,
    "alertRouting" JSONB NOT NULL DEFAULT '{}',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "organization_settings_pkey" PRIMARY KEY ("organizationId")
);

-- CreateTable
CREATE TABLE "user_preferences" (
    "userId" TEXT NOT NULL,
    "theme" TEXT NOT NULL DEFAULT 'system',
    "density" TEXT NOT NULL DEFAULT 'comfortable',
    "defaultTimeRange" TEXT NOT NULL DEFAULT '24h',
    "notificationOptOut" JSONB NOT NULL DEFAULT '{}',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_preferences_pkey" PRIMARY KEY ("userId")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE INDEX "users_status_idx" ON "users"("status");

-- CreateIndex
CREATE INDEX "memberships_organizationId_role_idx" ON "memberships"("organizationId", "role");

-- CreateIndex
CREATE INDEX "memberships_userId_idx" ON "memberships"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "memberships_organizationId_userId_key" ON "memberships"("organizationId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "sessions_refreshTokenHash_key" ON "sessions"("refreshTokenHash");

-- CreateIndex
CREATE INDEX "sessions_userId_revokedAt_idx" ON "sessions"("userId", "revokedAt");

-- CreateIndex
CREATE INDEX "sessions_expiresAt_idx" ON "sessions"("expiresAt");

-- CreateIndex
CREATE INDEX "process_nodes_organizationId_processConfigId_idx" ON "process_nodes"("organizationId", "processConfigId");

-- CreateIndex
CREATE UNIQUE INDEX "process_nodes_processConfigId_nodeKey_key" ON "process_nodes"("processConfigId", "nodeKey");

-- CreateIndex
CREATE INDEX "process_edges_organizationId_processConfigId_idx" ON "process_edges"("organizationId", "processConfigId");

-- CreateIndex
CREATE UNIQUE INDEX "process_edges_processConfigId_edgeKey_key" ON "process_edges"("processConfigId", "edgeKey");

-- CreateIndex
CREATE INDEX "process_dependencies_organizationId_processConfigId_idx" ON "process_dependencies"("organizationId", "processConfigId");

-- CreateIndex
CREATE UNIQUE INDEX "process_dependencies_processConfigId_name_key" ON "process_dependencies"("processConfigId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "integrations_apiKeyId_key" ON "integrations"("apiKeyId");

-- CreateIndex
CREATE INDEX "integrations_organizationId_state_idx" ON "integrations"("organizationId", "state");

-- CreateIndex
CREATE UNIQUE INDEX "integrations_organizationId_vendor_externalId_key" ON "integrations"("organizationId", "vendor", "externalId");

-- CreateIndex
CREATE INDEX "integration_processes_processConfigId_idx" ON "integration_processes"("processConfigId");

-- CreateIndex
CREATE INDEX "webhook_endpoints_organizationId_state_idx" ON "webhook_endpoints"("organizationId", "state");

-- CreateIndex
CREATE UNIQUE INDEX "recommendations_linkedSimulationId_key" ON "recommendations"("linkedSimulationId");

-- CreateIndex
CREATE INDEX "recommendations_organizationId_status_createdAt_idx" ON "recommendations"("organizationId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "recommendations_organizationId_processConfigId_idx" ON "recommendations"("organizationId", "processConfigId");

-- CreateIndex
CREATE UNIQUE INDEX "recommendation_steps_recommendationId_order_key" ON "recommendation_steps"("recommendationId", "order");

-- CreateIndex
CREATE INDEX "recommendation_risks_recommendationId_idx" ON "recommendation_risks"("recommendationId");

-- CreateIndex
CREATE UNIQUE INDEX "recommendation_projected_metrics_recommendationId_key_key" ON "recommendation_projected_metrics"("recommendationId", "key");

-- CreateIndex
CREATE INDEX "recommendation_decisions_recommendationId_createdAt_idx" ON "recommendation_decisions"("recommendationId", "createdAt");

-- CreateIndex
CREATE INDEX "recommendation_signals_signalId_idx" ON "recommendation_signals"("signalId");

-- CreateIndex
CREATE INDEX "simulations_organizationId_status_createdAt_idx" ON "simulations"("organizationId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "simulations_organizationId_processConfigId_idx" ON "simulations"("organizationId", "processConfigId");

-- CreateIndex
CREATE INDEX "scenario_levers_simulationId_idx" ON "scenario_levers"("simulationId");

-- CreateIndex
CREATE UNIQUE INDEX "simulation_metrics_simulationId_key_key" ON "simulation_metrics"("simulationId", "key");

-- CreateIndex
CREATE UNIQUE INDEX "simulation_node_outcomes_simulationId_nodeKey_key" ON "simulation_node_outcomes"("simulationId", "nodeKey");

-- CreateIndex
CREATE INDEX "audit_log_organizationId_occurredAt_idx" ON "audit_log"("organizationId", "occurredAt");

-- CreateIndex
CREATE INDEX "audit_log_occurredAt_idx" ON "audit_log"("occurredAt");

-- CreateIndex
CREATE INDEX "audit_log_organizationId_actorUserId_occurredAt_idx" ON "audit_log"("organizationId", "actorUserId", "occurredAt");

-- CreateIndex
CREATE INDEX "audit_log_organizationId_resourceType_resourceId_idx" ON "audit_log"("organizationId", "resourceType", "resourceId");

-- CreateIndex
CREATE INDEX "notifications_organizationId_userId_readAt_idx" ON "notifications"("organizationId", "userId", "readAt");

-- CreateIndex
CREATE INDEX "notifications_organizationId_createdAt_idx" ON "notifications"("organizationId", "createdAt");

-- CreateIndex
CREATE INDEX "api_keys_createdByUserId_idx" ON "api_keys"("createdByUserId");

-- CreateIndex
CREATE INDEX "process_configs_organizationId_ownerUserId_idx" ON "process_configs"("organizationId", "ownerUserId");

-- CreateIndex
CREATE UNIQUE INDEX "process_configs_organizationId_slug_key" ON "process_configs"("organizationId", "slug");

-- AddForeignKey
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "process_configs" ADD CONSTRAINT "process_configs_ownerUserId_fkey" FOREIGN KEY ("ownerUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "process_nodes" ADD CONSTRAINT "process_nodes_processConfigId_fkey" FOREIGN KEY ("processConfigId") REFERENCES "process_configs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "process_edges" ADD CONSTRAINT "process_edges_processConfigId_fkey" FOREIGN KEY ("processConfigId") REFERENCES "process_configs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "process_dependencies" ADD CONSTRAINT "process_dependencies_processConfigId_fkey" FOREIGN KEY ("processConfigId") REFERENCES "process_configs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integrations" ADD CONSTRAINT "integrations_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integrations" ADD CONSTRAINT "integrations_apiKeyId_fkey" FOREIGN KEY ("apiKeyId") REFERENCES "api_keys"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integration_processes" ADD CONSTRAINT "integration_processes_integrationId_fkey" FOREIGN KEY ("integrationId") REFERENCES "integrations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integration_processes" ADD CONSTRAINT "integration_processes_processConfigId_fkey" FOREIGN KEY ("processConfigId") REFERENCES "process_configs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_endpoints" ADD CONSTRAINT "webhook_endpoints_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recommendations" ADD CONSTRAINT "recommendations_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recommendations" ADD CONSTRAINT "recommendations_processConfigId_fkey" FOREIGN KEY ("processConfigId") REFERENCES "process_configs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recommendations" ADD CONSTRAINT "recommendations_linkedSimulationId_fkey" FOREIGN KEY ("linkedSimulationId") REFERENCES "simulations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recommendation_steps" ADD CONSTRAINT "recommendation_steps_recommendationId_fkey" FOREIGN KEY ("recommendationId") REFERENCES "recommendations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recommendation_risks" ADD CONSTRAINT "recommendation_risks_recommendationId_fkey" FOREIGN KEY ("recommendationId") REFERENCES "recommendations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recommendation_projected_metrics" ADD CONSTRAINT "recommendation_projected_metrics_recommendationId_fkey" FOREIGN KEY ("recommendationId") REFERENCES "recommendations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recommendation_decisions" ADD CONSTRAINT "recommendation_decisions_recommendationId_fkey" FOREIGN KEY ("recommendationId") REFERENCES "recommendations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recommendation_decisions" ADD CONSTRAINT "recommendation_decisions_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recommendation_signals" ADD CONSTRAINT "recommendation_signals_recommendationId_fkey" FOREIGN KEY ("recommendationId") REFERENCES "recommendations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recommendation_signals" ADD CONSTRAINT "recommendation_signals_signalId_fkey" FOREIGN KEY ("signalId") REFERENCES "signals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "simulations" ADD CONSTRAINT "simulations_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "simulations" ADD CONSTRAINT "simulations_processConfigId_fkey" FOREIGN KEY ("processConfigId") REFERENCES "process_configs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "simulations" ADD CONSTRAINT "simulations_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scenario_levers" ADD CONSTRAINT "scenario_levers_simulationId_fkey" FOREIGN KEY ("simulationId") REFERENCES "simulations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "simulation_metrics" ADD CONSTRAINT "simulation_metrics_simulationId_fkey" FOREIGN KEY ("simulationId") REFERENCES "simulations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "simulation_node_outcomes" ADD CONSTRAINT "simulation_node_outcomes_simulationId_fkey" FOREIGN KEY ("simulationId") REFERENCES "simulations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "organization_settings" ADD CONSTRAINT "organization_settings_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_preferences" ADD CONSTRAINT "user_preferences_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

