"""Pydantic schemas shared between HTTP transport, the ML kernel, and the
Node-side typed client.

Every field carries a docstring explaining its unit and nullability
convention: these payloads cross a language boundary, and the TypeScript
side has to mirror them by hand. A mismatch in nullability — e.g. the Node
side treating a missing SLA target as zero — is exactly the invariant the
whole product is built to avoid.
"""

from __future__ import annotations

from datetime import datetime
from enum import Enum
from typing import Any

from pydantic import BaseModel, ConfigDict, Field


class EventOutcome(str, Enum):
    """Matches the Node side's `CanonicalEvent.outcome` vocabulary."""

    SUCCESS = "success"
    FAILURE = "failure"
    TIMEOUT = "timeout"
    DEGRADED = "degraded"
    RETRY = "retry"


class CanonicalEvent(BaseModel):
    """Minimal projection of the InsideMap canonical event the ML side needs.

    Fields the Node repository carries but ML does not use (payload, metadata,
    severity vocabularies) are deliberately absent — a smaller contract is
    easier to version and keeps request bodies small.
    """

    model_config = ConfigDict(extra="ignore")

    id: str
    organization_id: str = Field(alias="organizationId")
    process_id: str | None = Field(default=None, alias="processId")
    correlation_id: str | None = Field(default=None, alias="correlationId")
    event_type: str = Field(alias="eventType")
    outcome: EventOutcome
    timestamp: int = Field(description="Epoch ms the event occurred.")
    duration_ms: int | None = Field(default=None, alias="durationMs")


class ModelMetadata(BaseModel):
    """Reproducibility card for one model artefact.

    The three fields that make a run reproducible — framework version,
    training data fingerprint, and training seed — are carried everywhere a
    prediction travels, so an operator can always answer the question
    'what trained this?'.
    """

    name: str
    version: str
    framework: str
    framework_version: str
    trained_at: datetime
    training_rows: int
    seed: int
    features: list[str]
    hyperparameters: dict[str, Any] = Field(default_factory=dict)
    metrics: dict[str, float] = Field(default_factory=dict)
    data_fingerprint: str


class SlaRiskRequest(BaseModel):
    """Input for the delay-risk predictor."""

    organization_id: str = Field(alias="organizationId")
    process_id: str = Field(alias="processId")
    events: list[CanonicalEvent]
    sla_target_ms: int | None = Field(
        default=None,
        alias="slaTargetMs",
        description=(
            "Milliseconds. Null means 'no SLA declared': the predictor still "
            "returns a probability over the inferred duration distribution, "
            "and the Node side decides whether to surface it."
        ),
    )
    now_ms: int | None = Field(
        default=None,
        alias="nowMs",
        description="Clock override for determinism in tests.",
    )


class CaseRisk(BaseModel):
    case_id: str = Field(alias="caseId")
    risk: float = Field(ge=0.0, le=1.0)
    predicted_remaining_ms: float | None = Field(default=None, alias="predictedRemainingMs")
    confidence: float = Field(ge=0.0, le=1.0)
    reasons: list[str]


class SlaRiskResponse(BaseModel):
    """Per-case risk scores plus aggregate statistics for the process."""

    organization_id: str = Field(alias="organizationId")
    process_id: str = Field(alias="processId")
    cases: list[CaseRisk]
    aggregate_risk: float = Field(
        ge=0.0,
        le=1.0,
        alias="aggregateRisk",
        description="Share of open cases whose predicted risk is >= 0.5.",
    )
    model: ModelMetadata


class AnomalyRequest(BaseModel):
    organization_id: str = Field(alias="organizationId")
    events: list[CanonicalEvent]
    bucket_minutes: int = Field(
        default=60,
        ge=1,
        le=60 * 24,
        alias="bucketMinutes",
        description="Width of each time bucket for the event-rate series.",
    )


class AnomalyPoint(BaseModel):
    bucket_start_ms: int = Field(alias="bucketStartMs")
    observed: float
    expected: float
    deviation_sigma: float = Field(alias="deviationSigma")
    anomaly_score: float = Field(ge=0.0, le=1.0, alias="anomalyScore")
    is_anomaly: bool = Field(alias="isAnomaly")


class AnomalyResponse(BaseModel):
    organization_id: str = Field(alias="organizationId")
    bucket_minutes: int = Field(alias="bucketMinutes")
    points: list[AnomalyPoint]
    model: ModelMetadata


class ForecastRequest(BaseModel):
    organization_id: str = Field(alias="organizationId")
    events: list[CanonicalEvent]
    bucket_minutes: int = Field(default=60, ge=1, le=60 * 24, alias="bucketMinutes")
    horizon_buckets: int = Field(default=12, ge=1, le=168, alias="horizonBuckets")


class ForecastPoint(BaseModel):
    bucket_start_ms: int = Field(alias="bucketStartMs")
    forecast: float
    lower: float
    upper: float


class ForecastResponse(BaseModel):
    organization_id: str = Field(alias="organizationId")
    bucket_minutes: int = Field(alias="bucketMinutes")
    horizon_buckets: int = Field(alias="horizonBuckets")
    points: list[ForecastPoint]
    model: ModelMetadata


class ConformanceRequest(BaseModel):
    organization_id: str = Field(alias="organizationId")
    process_id: str = Field(alias="processId")
    events: list[CanonicalEvent]


class VariantSummary(BaseModel):
    variant: list[str]
    cases: int
    conformance_score: float = Field(ge=0.0, le=1.0, alias="conformanceScore")


class ConformanceResponse(BaseModel):
    organization_id: str = Field(alias="organizationId")
    process_id: str = Field(alias="processId")
    total_cases: int = Field(alias="totalCases")
    distinct_variants: int = Field(alias="distinctVariants")
    reference_variant: list[str] = Field(
        alias="referenceVariant",
        description="The most common happy path. Nothing is 'correct', just common.",
    )
    reference_support: float = Field(
        ge=0.0,
        le=1.0,
        alias="referenceSupport",
        description="Share of cases that followed the reference variant exactly.",
    )
    variants: list[VariantSummary]
    conformance_score: float = Field(ge=0.0, le=1.0, alias="conformanceScore")
    model: ModelMetadata


class HealthResponse(BaseModel):
    status: str
    service: str
    version: str
    models: list[ModelMetadata]
