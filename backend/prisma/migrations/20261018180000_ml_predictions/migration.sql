-- Phase 3 of the local-AI plan: cached ML predictions.
--
-- A single table (`ml_predictions`) that holds every answer the Python ML
-- service has produced for this tenant. Rows are immutable — the refresh
-- endpoint inserts, it never updates — so the AI agent and the dashboard
-- always see a consistent snapshot even while a new refresh is running.
--
-- The denormalised model-metadata columns (name, version, framework,
-- fingerprint) are what makes an answer the assistant quotes auditable
-- without a join: an operator can grep the prediction table for every
-- score produced by a given model version.

-- CreateEnum
CREATE TYPE "MlPredictionKind" AS ENUM (
  'SLA_RISK',
  'ANOMALY_SERIES',
  'FORECAST',
  'CONFORMANCE'
);

-- CreateTable
CREATE TABLE "ml_predictions" (
    "id"              TEXT NOT NULL,
    "organizationId"  TEXT NOT NULL,
    "processId"       TEXT,
    "kind"            "MlPredictionKind" NOT NULL,
    "computedAt"      BIGINT NOT NULL,
    "payload"         JSONB NOT NULL,
    "modelName"       TEXT NOT NULL,
    "modelVersion"    TEXT NOT NULL,
    "modelFramework"  TEXT NOT NULL,
    "dataFingerprint" TEXT NOT NULL,
    "summary"         TEXT NOT NULL,
    "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ml_predictions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
--
-- The hot path is "give me the latest prediction of kind K for this process
-- in this tenant" — the AI tool runs this on every answer. A composite
-- (organizationId, kind, processId, computedAt DESC) index serves it with
-- a single range scan.
CREATE INDEX "ml_predictions_latest"
  ON "ml_predictions" ("organizationId", "kind", "processId", "computedAt" DESC);

-- CreateIndex
--
-- Secondary path: "show me recent predictions regardless of kind" for the
-- UI list.
CREATE INDEX "ml_predictions_recent"
  ON "ml_predictions" ("organizationId", "createdAt" DESC);

-- AddForeignKey
ALTER TABLE "ml_predictions"
  ADD CONSTRAINT "ml_predictions_organizationId_fkey"
  FOREIGN KEY ("organizationId")
  REFERENCES "organizations"("id")
  ON DELETE CASCADE
  ON UPDATE CASCADE;
