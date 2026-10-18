/**
 * Typed mirrors of the Python ML service's response payloads.
 *
 * These interfaces are the single source of truth on the Node side for what
 * the ML endpoints return. They are **manually** kept in sync with
 * `backend/ml-service/app/types.py` — a code-generator across language
 * boundaries buys too little for a four-endpoint contract — and are
 * exercised by the e2e tests, which stub the HTTP surface against this
 * exact shape.
 *
 * The convention everywhere here is `camelCase` on the wire. The Python
 * side uses pydantic field aliases to accept and emit camelCase too, so
 * the two services talk one dialect.
 */

export interface MlModelMetadata {
  name: string;
  version: string;
  framework: string;
  frameworkVersion: string;
  trainedAt: string;
  trainingRows: number;
  seed: number;
  features: string[];
  hyperparameters: Record<string, unknown>;
  metrics: Record<string, number>;
  dataFingerprint: string;
}

export interface MlCaseRisk {
  caseId: string;
  risk: number;
  predictedRemainingMs: number | null;
  confidence: number;
  reasons: string[];
}

export interface MlSlaRiskResponse {
  organizationId: string;
  processId: string;
  cases: MlCaseRisk[];
  aggregateRisk: number;
  model: MlModelMetadata;
}

export interface MlAnomalyPoint {
  bucketStartMs: number;
  observed: number;
  expected: number;
  deviationSigma: number;
  anomalyScore: number;
  isAnomaly: boolean;
}

export interface MlAnomalyResponse {
  organizationId: string;
  bucketMinutes: number;
  points: MlAnomalyPoint[];
  model: MlModelMetadata;
}

export interface MlForecastPoint {
  bucketStartMs: number;
  forecast: number;
  lower: number;
  upper: number;
}

export interface MlForecastResponse {
  organizationId: string;
  bucketMinutes: number;
  horizonBuckets: number;
  points: MlForecastPoint[];
  model: MlModelMetadata;
}

export interface MlVariantSummary {
  variant: string[];
  cases: number;
  conformanceScore: number;
}

export interface MlConformanceResponse {
  organizationId: string;
  processId: string;
  totalCases: number;
  distinctVariants: number;
  referenceVariant: string[];
  referenceSupport: number;
  variants: MlVariantSummary[];
  conformanceScore: number;
  model: MlModelMetadata;
}

export interface MlHealthResponse {
  status: string;
  service: string;
  version: string;
  models: MlModelMetadata[];
}

export interface MlEventPayload {
  id: string;
  organizationId: string;
  processId: string | null;
  correlationId: string | null;
  eventType: string;
  outcome: string;
  timestamp: number;
  durationMs: number | null;
}
