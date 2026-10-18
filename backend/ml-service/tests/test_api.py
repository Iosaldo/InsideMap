"""End-to-end coverage of the FastAPI HTTP surface.

Each test boots the full app with the Starlette TestClient so the exact
request/response contract the Node side depends on is exercised. The ML
kernel itself is covered by the dedicated unit tests under
`test_training.py`, `test_features.py` and friends — these tests only
assert transport-level behaviour (status codes, shape, auth, isolation).
"""

from __future__ import annotations

from fastapi.testclient import TestClient

from app.fixtures import generate_event_log


def _events_payload(**kwargs):
    return [event.as_json() for event in generate_event_log(**kwargs)]


def test_health_lists_zero_models_initially(fresh_app, clean_model_store, no_api_key):
    client = TestClient(fresh_app().app)
    response = client.get("/health")
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ok"
    assert body["service"] == "insidemap-ml"
    assert body["models"] == []


def test_health_rejects_missing_token_when_api_key_configured(fresh_app, clean_model_store, monkeypatch):
    monkeypatch.setenv("ML_API_KEY", "s3cret")
    client = TestClient(fresh_app().app)

    unauthenticated = client.get("/health")
    assert unauthenticated.status_code == 401

    ok = client.get("/health", headers={"Authorization": "Bearer s3cret"})
    assert ok.status_code == 200


def test_predict_sla_risk_returns_per_case_probabilities(fresh_app, clean_model_store, no_api_key):
    events = _events_payload(cases=120, stressed_fraction=0.3, seed=7)
    payload = {
        "organizationId": "org_a",
        "processId": "checkout",
        "slaTargetMs": 8_000,
        "nowMs": max(event["timestamp"] for event in events) + 1,
        "events": events,
    }

    client = TestClient(fresh_app().app)
    response = client.post("/predict/sla-risk", json=payload)
    assert response.status_code == 200
    body = response.json()
    assert body["organizationId"] == "org_a"
    assert body["processId"] == "checkout"
    assert body["model"]["name"] == "sla-risk"
    assert len(body["cases"]) > 0
    for case in body["cases"]:
        assert 0.0 <= case["risk"] <= 1.0
        assert 0.0 <= case["confidence"] <= 1.0
        assert case["reasons"]  # non-empty — always some explanation
    # Aggregate must be the share of cases flagged, which can be 0 for a
    # mostly-happy log but must never be NaN.
    assert 0.0 <= body["aggregateRisk"] <= 1.0


def test_anomalies_endpoint_flags_injected_spike(fresh_app, clean_model_store, no_api_key):
    events = _events_payload(
        cases=120,
        anomaly_bucket=5,
        anomaly_multiplier=8.0,
        seed=5,
    )
    payload = {"organizationId": "org_a", "events": events, "bucketMinutes": 60}

    client = TestClient(fresh_app().app)
    response = client.post("/anomalies", json=payload)
    assert response.status_code == 200
    body = response.json()
    flagged = [point for point in body["points"] if point["isAnomaly"]]
    # The injected spike should be visible as an anomaly.
    assert len(flagged) >= 1


def test_forecast_returns_requested_horizon_with_intervals(fresh_app, clean_model_store, no_api_key):
    events = _events_payload(cases=200, seed=3)
    payload = {
        "organizationId": "org_a",
        "events": events,
        "bucketMinutes": 60,
        "horizonBuckets": 6,
    }

    client = TestClient(fresh_app().app)
    response = client.post("/forecast", json=payload)
    assert response.status_code == 200
    body = response.json()
    assert len(body["points"]) == 6
    for point in body["points"]:
        assert point["lower"] <= point["forecast"] <= point["upper"]
        assert point["lower"] >= 0  # the event rate cannot be negative


def test_conformance_identifies_reference_variant(fresh_app, clean_model_store, no_api_key):
    events = _events_payload(cases=200, stressed_fraction=0.2, seed=11)
    payload = {"organizationId": "org_a", "processId": "checkout", "events": events}

    client = TestClient(fresh_app().app)
    response = client.post("/conformance", json=payload)
    assert response.status_code == 200
    body = response.json()
    assert body["processId"] == "checkout"
    assert body["totalCases"] > 0
    assert body["referenceSupport"] > 0.5  # 80%+ of cases follow the happy path
    assert body["referenceVariant"] == [
        "ingest",
        "validate",
        "authorize",
        "execute",
        "settle",
        "notify",
    ]
    assert 0.0 <= body["conformanceScore"] <= 1.0


def test_predict_rejects_empty_log(fresh_app, clean_model_store, no_api_key):
    payload = {"organizationId": "org_a", "processId": "checkout", "events": []}
    client = TestClient(fresh_app().app)
    response = client.post("/predict/sla-risk", json=payload)
    assert response.status_code == 400
