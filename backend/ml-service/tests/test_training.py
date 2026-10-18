"""Training-pipeline invariants.

These tests pin behaviour that would otherwise regress silently: data
fingerprint stability (two runs on identical data produce identical
metadata), seed reproducibility (two runs with the same seed produce
identical scores), and the baseline-fallback behaviour (a tiny dataset
cannot be trained on and must honestly say so).
"""

from __future__ import annotations

from app.features import build_case_table, events_to_dataframe
from app.fixtures import generate_event_log
from app.training import predict_sla_risk, save_model, load_model, train_sla_risk_model
from app.types import CanonicalEvent


def _canonical(events):
    return [CanonicalEvent.model_validate(event.as_json()) for event in events]


# 15 000 ms sits between the nominal case duration (~7.5 s) and the stressed
# case duration (~21 s) in the synthetic generator, so both classes are
# present and the model trains for real rather than falling back to the
# majority baseline.
TRAINABLE_SLA_MS = 15_000


def test_fingerprint_stable_across_runs(tmp_path):
    events = _canonical(generate_event_log(cases=200, seed=1))
    first = train_sla_risk_model(events, sla_target_ms=TRAINABLE_SLA_MS, seed=42)
    second = train_sla_risk_model(events, sla_target_ms=TRAINABLE_SLA_MS, seed=42)
    assert first.metadata.data_fingerprint == second.metadata.data_fingerprint
    assert first.metadata.features == second.metadata.features


def test_seed_makes_scoring_reproducible():
    events = _canonical(generate_event_log(cases=200, seed=1))
    now_ms = max(event.timestamp for event in events) + 1
    frame = events_to_dataframe(events)
    cases = build_case_table(frame, now_ms=now_ms)

    first = train_sla_risk_model(events, sla_target_ms=TRAINABLE_SLA_MS, seed=42, now_ms=now_ms)
    second = train_sla_risk_model(events, sla_target_ms=TRAINABLE_SLA_MS, seed=42, now_ms=now_ms)

    pred_a = predict_sla_risk(first, cases)
    pred_b = predict_sla_risk(second, cases)
    assert pred_a.shape == pred_b.shape
    assert (pred_a == pred_b).all()


def test_tiny_log_falls_back_to_baseline_and_flags_it():
    events = _canonical(generate_event_log(cases=5, seed=99))
    model = train_sla_risk_model(events, sla_target_ms=TRAINABLE_SLA_MS)
    assert model.metadata.framework == "baseline-majority"
    assert model.metadata.metrics.get("baseline_fallback") == 1.0


def test_persistence_roundtrip(tmp_path):
    events = _canonical(generate_event_log(cases=200, seed=1))
    model = train_sla_risk_model(events, sla_target_ms=TRAINABLE_SLA_MS, seed=42)
    path = save_model(model, tmp_path)
    loaded = load_model(path)

    assert loaded.metadata.data_fingerprint == model.metadata.data_fingerprint
    assert loaded.metadata.seed == model.metadata.seed
    assert loaded.metadata.features == model.metadata.features


def test_predictions_discriminate_stressed_from_healthy_cases():
    """The trained model must assign a higher mean risk to stressed cases
    than to the baseline. A model that cannot pass this smoke test is not
    worth storing — it would mislead the AI agent downstream.
    """

    events = _canonical(generate_event_log(cases=400, stressed_fraction=0.3, seed=1))
    now_ms = max(event.timestamp for event in events) + 1
    frame = events_to_dataframe(events)
    cases = build_case_table(frame, now_ms=now_ms)

    model = train_sla_risk_model(events, sla_target_ms=TRAINABLE_SLA_MS, seed=42, now_ms=now_ms)
    predictions = predict_sla_risk(model, cases)

    # Stressed cases drop one activity in the middle, so stages_observed
    # is less than 6; use that as the ground-truth split.
    stressed_mask = cases["stages_observed"] < 6
    assert predictions[stressed_mask].mean() > predictions[~stressed_mask].mean()
