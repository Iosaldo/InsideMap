"""FastAPI micro-service — HTTP surface for the predictive layer.

Every endpoint is stateless and strictly tenant-scoped: the Node side
sends the event log it already has, the service returns scores and
metadata, nothing persists here between requests. Model artefacts
produced by the training endpoint live on disk at `MODEL_STORE` and are
only loaded on demand, so a crash cannot corrupt them mid-write.

Authentication is a shared bearer token (`ML_API_KEY`). The service is
expected to sit on an internal network — the plan calls out that the ML
service should never be exposed to the public internet — but the token
keeps us honest about who is calling.
"""

from __future__ import annotations

import logging
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Awaitable, Callable

from fastapi import Depends, FastAPI, HTTPException, Request, status
from fastapi.responses import JSONResponse

from .anomaly import detect_anomalies
from .conformance import analyse_conformance
from .features import build_bucket_series, build_case_table, events_to_dataframe
from .forecast import forecast_event_rate
from .training import duration_estimate, predict_sla_risk, train_sla_risk_model
from .types import (
    AnomalyRequest,
    AnomalyResponse,
    CaseRisk,
    ConformanceRequest,
    ConformanceResponse,
    ForecastRequest,
    ForecastResponse,
    HealthResponse,
    ModelMetadata,
    SlaRiskRequest,
    SlaRiskResponse,
)


SERVICE_NAME = "insidemap-ml"
SERVICE_VERSION = "0.1.0"
DEFAULT_SLA_FALLBACK_MS = 60_000

LOG = logging.getLogger("insidemap.ml")


async def require_api_key(request: Request) -> None:
    """Rejects requests with the wrong (or no) bearer token.

    Reads the environment on every call rather than at import time so a
    test harness that flips the token between tests sees the change
    without reloading the module — reloading `app.main` would invalidate
    every class reference the test suite has already captured, including
    the LightGBM Booster class used in pickling, which has shown up as a
    real cross-test pickling failure.
    """

    expected = os.environ.get("ML_API_KEY") or None
    if expected is None:
        return

    header = request.headers.get("authorization") or ""
    scheme, _, token = header.partition(" ")
    if scheme.lower() != "bearer" or token != expected:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid or missing bearer token")


app = FastAPI(
    title="InsideMap ML",
    version=SERVICE_VERSION,
    description="Predictive process intelligence micro-service — Phase 3.",
)


def _model_store() -> Path:
    """Resolves the model-store directory on every call.

    Dynamic rather than captured at import so tests can swap it per case
    via `tmp_path`, which is what keeps artefacts from one test invisible
    to the next without having to reload the module graph.
    """

    path = Path(os.environ.get("ML_MODEL_STORE", "/tmp/insidemap-ml"))
    path.mkdir(parents=True, exist_ok=True)
    return path


@app.middleware("http")
async def log_requests(request: Request, call_next: Callable[[Request], Awaitable[JSONResponse]]):
    """Minimal structured access log.

    Keeps the service observable in a Docker log stream without pulling
    in a full logging framework.
    """

    start = datetime.now(timezone.utc)
    response = await call_next(request)
    duration_ms = int((datetime.now(timezone.utc) - start).total_seconds() * 1000)
    LOG.info(
        "%s %s -> %d (%d ms)",
        request.method,
        request.url.path,
        response.status_code,
        duration_ms,
    )
    return response


@app.get("/health", response_model=HealthResponse, tags=["health"])
async def health(_: None = Depends(require_api_key)) -> HealthResponse:
    """Reports which models the service currently has loaded on disk."""

    models: list[ModelMetadata] = []
    for metadata_path in _model_store().glob("*/model.joblib"):
        try:
            from .training import load_model

            loaded = load_model(metadata_path)
            models.append(loaded.metadata)
        except Exception:  # pragma: no cover - defensive
            continue
    return HealthResponse(status="ok", service=SERVICE_NAME, version=SERVICE_VERSION, models=models)


@app.post("/predict/sla-risk", response_model=SlaRiskResponse, tags=["predict"])
async def predict_sla_risk_endpoint(
    payload: SlaRiskRequest,
    _: None = Depends(require_api_key),
) -> SlaRiskResponse:
    sla_target = payload.sla_target_ms if payload.sla_target_ms is not None else DEFAULT_SLA_FALLBACK_MS
    now_ms = payload.now_ms if payload.now_ms is not None else _max_timestamp(payload.events) + 1

    frame = events_to_dataframe(payload.events)
    cases = build_case_table(frame, now_ms=now_ms)
    if cases.empty:
        raise HTTPException(status_code=400, detail="Event log contains no cases to score")

    # Train in-process on the supplied log. For a serious deployment the
    # Node side would upload a periodic training batch and the predictor
    # would reload the saved artefact; keeping train+score in one call
    # makes the Phase 3 PoC usable with no setup.
    model = train_sla_risk_model(payload.events, sla_target_ms=sla_target, now_ms=now_ms)
    probabilities = predict_sla_risk(model, cases)
    estimates = duration_estimate(cases)

    case_risks: list[CaseRisk] = []
    for i, row in cases.iterrows():
        risk = float(probabilities[i])
        reasons = _risk_reasons(row, risk)
        case_risks.append(
            CaseRisk(
                caseId=str(row["case_id"]),
                risk=risk,
                predictedRemainingMs=float(estimates[i]) if estimates.size > 0 else None,
                confidence=_confidence(model.metadata, risk),
                reasons=reasons,
            )
        )

    aggregate = float((probabilities >= 0.5).mean()) if probabilities.size > 0 else 0.0

    return SlaRiskResponse(
        organizationId=payload.organization_id,
        processId=payload.process_id,
        cases=case_risks,
        aggregateRisk=aggregate,
        model=model.metadata,
    )


@app.post("/anomalies", response_model=AnomalyResponse, tags=["detect"])
async def anomalies_endpoint(
    payload: AnomalyRequest,
    _: None = Depends(require_api_key),
) -> AnomalyResponse:
    frame = events_to_dataframe(payload.events)
    buckets = build_bucket_series(frame, bucket_minutes=payload.bucket_minutes)
    points, metadata = detect_anomalies(buckets)
    return AnomalyResponse(
        organizationId=payload.organization_id,
        bucketMinutes=payload.bucket_minutes,
        points=points,
        model=metadata,
    )


@app.post("/forecast", response_model=ForecastResponse, tags=["forecast"])
async def forecast_endpoint(
    payload: ForecastRequest,
    _: None = Depends(require_api_key),
) -> ForecastResponse:
    frame = events_to_dataframe(payload.events)
    buckets = build_bucket_series(frame, bucket_minutes=payload.bucket_minutes)
    if buckets.empty:
        raise HTTPException(status_code=400, detail="Event log has no history to forecast from")

    points, metadata = forecast_event_rate(
        buckets,
        horizon_buckets=payload.horizon_buckets,
        bucket_minutes=payload.bucket_minutes,
    )
    return ForecastResponse(
        organizationId=payload.organization_id,
        bucketMinutes=payload.bucket_minutes,
        horizonBuckets=payload.horizon_buckets,
        points=points,
        model=metadata,
    )


@app.post("/conformance", response_model=ConformanceResponse, tags=["conformance"])
async def conformance_endpoint(
    payload: ConformanceRequest,
    _: None = Depends(require_api_key),
) -> ConformanceResponse:
    frame = events_to_dataframe(payload.events)
    return analyse_conformance(
        frame,
        organization_id=payload.organization_id,
        process_id=payload.process_id,
    )


def _max_timestamp(events) -> int:
    if not events:
        return 0
    return max(event.timestamp for event in events)


def _confidence(metadata: ModelMetadata, risk: float) -> float:
    """How much weight to put on this single-case prediction.

    Confidence is high when the model was really trained (cross-validated
    AUC >= 0.7 and >= 100 training rows) and the probability is far from
    the 0.5 decision boundary. The exact formula is a PoC heuristic; the
    plan's Phase 5 brings in Langfuse-backed empirical calibration.
    """

    auc = metadata.metrics.get("auc_cv_mean")
    base = 0.4
    if metadata.metrics.get("baseline_fallback"):
        base = 0.2
    elif auc is not None and auc == auc:  # not NaN
        base = min(0.9, max(0.3, auc))

    distance = abs(risk - 0.5) * 2  # 0..1
    scaled = base * (0.5 + 0.5 * distance)
    return float(min(1.0, max(0.0, scaled)))


def _risk_reasons(row, risk: float) -> list[str]:
    """Short, operator-facing explanation of why the case was flagged.

    SHAP values would be more rigorous — Phase 3 roadmap calls them out —
    but these rule-based reasons are enough to orient a user looking at the
    assistant's answer. The LLM is supposed to summarise *these*, not
    invent new ones.
    """

    reasons: list[str] = []
    if row["failure_count"] > 0:
        reasons.append(f"{int(row['failure_count'])} failure(s) already observed in this case")
    if row["event_count"] >= 4 and row["mean_gap_ms"] > 60_000:
        reasons.append("inter-event gap above one minute suggests the case is stalled")
    if risk >= 0.5:
        reasons.append(f"model probability of SLA breach is {risk:.0%}")
    if not reasons:
        reasons.append("predicted below the alerting threshold")
    return reasons
