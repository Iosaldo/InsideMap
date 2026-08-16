-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "Plan" AS ENUM ('TRIAL', 'BUSINESS', 'ENTERPRISE');

-- CreateEnum
CREATE TYPE "ProcessingStatus" AS ENUM ('PENDING', 'PROCESSING', 'PROCESSED', 'FAILED', 'DUPLICATE');

-- CreateEnum
CREATE TYPE "EventOutcome" AS ENUM ('SUCCESS', 'FAILURE', 'RETRY', 'TIMEOUT', 'DEGRADED');

-- CreateEnum
CREATE TYPE "EventSeverity" AS ENUM ('INFO', 'NOTICE', 'WARNING', 'ERROR');

-- CreateEnum
CREATE TYPE "SignalSeverity" AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL');

-- CreateEnum
CREATE TYPE "SignalState" AS ENUM ('ACTIVE', 'ACKNOWLEDGED', 'RESOLVED', 'MUTED');

-- CreateEnum
CREATE TYPE "SignalCategory" AS ENUM ('ANOMALY', 'LATENCY', 'FAILURE_RISK', 'CAPACITY', 'DEPENDENCY', 'SLA', 'BEHAVIOR_CHANGE');

-- CreateEnum
CREATE TYPE "BaselineMetric" AS ENUM ('ERROR_RATE', 'LATENCY_P95', 'THROUGHPUT');

-- CreateTable
CREATE TABLE "organizations" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "plan" "Plan" NOT NULL DEFAULT 'TRIAL',
    "region" TEXT NOT NULL DEFAULT 'eu-west-1',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "organizations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "api_keys" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "hash" TEXT NOT NULL,
    "scopes" TEXT[],
    "webhookSecret" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "api_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "process_configs" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "scopeKey" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "businessImpact" DOUBLE PRECISION NOT NULL DEFAULT 0.5,
    "slaTargetMs" INTEGER,
    "costPerFailure" DECIMAL(12,4),
    "currency" TEXT NOT NULL DEFAULT 'EUR',

    CONSTRAINT "process_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "events" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "sourceEventId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "entityType" TEXT,
    "entityId" TEXT,
    "correlationId" TEXT,
    "processId" TEXT,
    "timestamp" BIGINT NOT NULL,
    "receivedAt" BIGINT NOT NULL,
    "outcome" "EventOutcome" NOT NULL,
    "severity" "EventSeverity" NOT NULL,
    "durationMs" INTEGER,
    "message" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "metadata" JSONB NOT NULL,
    "schemaVersion" INTEGER NOT NULL DEFAULT 1,
    "processingStatus" "ProcessingStatus" NOT NULL DEFAULT 'PENDING',
    "processingError" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "signals" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "scopeKey" TEXT NOT NULL,
    "processId" TEXT,
    "processName" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "category" "SignalCategory" NOT NULL,
    "severity" "SignalSeverity" NOT NULL,
    "state" "SignalState" NOT NULL DEFAULT 'ACTIVE',
    "confidence" DOUBLE PRECISION NOT NULL,
    "detector" TEXT NOT NULL,
    "detectedAt" BIGINT NOT NULL,
    "lastSeenAt" BIGINT NOT NULL,
    "durationMinutes" INTEGER NOT NULL DEFAULT 0,
    "impactStatement" TEXT NOT NULL,
    "potentialImpactAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "potentialImpactCurrency" TEXT NOT NULL DEFAULT 'EUR',
    "riskScore" DOUBLE PRECISION NOT NULL,
    "riskComponents" JSONB NOT NULL,
    "recurrence" INTEGER NOT NULL DEFAULT 0,
    "acknowledgedBy" TEXT,
    "relatedEventIds" TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "signals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "signal_evidence" (
    "id" TEXT NOT NULL,
    "signalId" TEXT NOT NULL,
    "statement" TEXT NOT NULL,
    "measurement" TEXT NOT NULL,
    "metric" TEXT NOT NULL,
    "value" DOUBLE PRECISION NOT NULL,
    "baseline" DOUBLE PRECISION,
    "deviation" DOUBLE PRECISION,
    "source" TEXT NOT NULL,
    "observedAt" BIGINT NOT NULL,

    CONSTRAINT "signal_evidence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "signal_hypotheses" (
    "id" TEXT NOT NULL,
    "signalId" TEXT NOT NULL,
    "statement" TEXT NOT NULL,
    "likelihood" DOUBLE PRECISION NOT NULL,
    "supportingEvidenceIds" TEXT[],
    "contradictingEvidenceIds" TEXT[],
    "verificationStep" TEXT NOT NULL,

    CONSTRAINT "signal_hypotheses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "baselines" (
    "organizationId" TEXT NOT NULL,
    "scopeKey" TEXT NOT NULL,
    "metric" "BaselineMetric" NOT NULL,
    "mean" DOUBLE PRECISION NOT NULL,
    "variance" DOUBLE PRECISION NOT NULL,
    "observations" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" BIGINT NOT NULL,

    CONSTRAINT "baselines_pkey" PRIMARY KEY ("organizationId","scopeKey","metric")
);

-- CreateTable
CREATE TABLE "detected_conditions" (
    "organizationId" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "consecutiveHits" INTEGER NOT NULL DEFAULT 0,
    "firstSeenAt" BIGINT NOT NULL,
    "lastSeenAt" BIGINT NOT NULL,

    CONSTRAINT "detected_conditions_pkey" PRIMARY KEY ("organizationId","fingerprint")
);

-- CreateIndex
CREATE UNIQUE INDEX "organizations_slug_key" ON "organizations"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "api_keys_prefix_key" ON "api_keys"("prefix");

-- CreateIndex
CREATE INDEX "api_keys_organizationId_idx" ON "api_keys"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "process_configs_organizationId_scopeKey_key" ON "process_configs"("organizationId", "scopeKey");

-- CreateIndex
CREATE INDEX "events_org_process_time" ON "events"("organizationId", "processId", "timestamp");

-- CreateIndex
CREATE INDEX "events_org_time_id" ON "events"("organizationId", "timestamp", "id");

-- CreateIndex
CREATE INDEX "events_org_status" ON "events"("organizationId", "processingStatus");

-- CreateIndex
CREATE INDEX "events_org_correlation" ON "events"("organizationId", "correlationId");

-- CreateIndex
CREATE UNIQUE INDEX "events_org_idempotency_key" ON "events"("organizationId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "signals_org_state_severity" ON "signals"("organizationId", "state", "severity", "detectedAt");

-- CreateIndex
CREATE INDEX "signals_org_process" ON "signals"("organizationId", "processId");

-- CreateIndex
CREATE UNIQUE INDEX "signals_org_fingerprint_state" ON "signals"("organizationId", "fingerprint", "state");

-- CreateIndex
CREATE INDEX "signal_evidence_signalId_idx" ON "signal_evidence"("signalId");

-- CreateIndex
CREATE INDEX "signal_hypotheses_signalId_idx" ON "signal_hypotheses"("signalId");

-- AddForeignKey
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "process_configs" ADD CONSTRAINT "process_configs_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "events" ADD CONSTRAINT "events_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "signals" ADD CONSTRAINT "signals_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "signal_evidence" ADD CONSTRAINT "signal_evidence_signalId_fkey" FOREIGN KEY ("signalId") REFERENCES "signals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "signal_hypotheses" ADD CONSTRAINT "signal_hypotheses_signalId_fkey" FOREIGN KEY ("signalId") REFERENCES "signals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "baselines" ADD CONSTRAINT "baselines_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "detected_conditions" ADD CONSTRAINT "detected_conditions_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

