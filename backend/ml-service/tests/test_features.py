"""Feature-engineering invariants.

Three things that are easy to get wrong and are the whole point of the
module: tenant isolation on grouping, honest nulls in durations, dense
bucket series.
"""

from __future__ import annotations

import pandas as pd

from app.features import (
    build_bucket_series,
    build_case_table,
    build_variants,
    events_to_dataframe,
    label_sla_breach,
)
from app.fixtures import generate_event_log
from app.types import CanonicalEvent


def _as_canonical(events):
    return [CanonicalEvent.model_validate(event.as_json()) for event in events]


def test_case_table_sums_durations_only_for_cases_with_durations():
    events = _as_canonical(generate_event_log(cases=5, seed=1))
    frame = events_to_dataframe(events)
    # Null out the duration on every event of case_0000 so the aggregate
    # must fall back to has_durations=False rather than silently summing
    # NaN as 0.
    frame.loc[frame["correlation_id"] == "case_0000", "duration_ms"] = pd.NA
    frame["is_failure"] = frame["outcome"].isin({"failure", "timeout"})
    now = int(frame["timestamp"].max() + 1)
    cases = build_case_table(frame, now_ms=now)

    row = cases.set_index("case_id").loc["case_0000"]
    assert row["has_durations"] is False or row["has_durations"] == False  # noqa: E712
    assert row["total_duration_ms"] == 0.0


def test_bucket_series_is_dense_within_observed_window():
    events = _as_canonical(generate_event_log(cases=50, seed=3))
    frame = events_to_dataframe(events)
    buckets = build_bucket_series(frame, bucket_minutes=60)

    # No gaps: every consecutive bucket is exactly one hour apart.
    deltas = buckets["bucket_start_ms"].diff().dropna().unique()
    assert len(deltas) == 1
    assert deltas[0] == 60 * 60 * 1000


def test_variants_sorted_by_frequency_descending():
    events = _as_canonical(generate_event_log(cases=200, stressed_fraction=0.1, seed=5))
    frame = events_to_dataframe(events)
    variants = build_variants(frame)
    assert variants[0][1] >= variants[-1][1]
    assert variants[0][1] >= sum(count for _, count in variants[1:])  # modal path dominates


def test_label_sla_breach_null_target_returns_all_zero():
    events = _as_canonical(generate_event_log(cases=20, seed=11))
    frame = events_to_dataframe(events)
    cases = build_case_table(frame, now_ms=int(frame["timestamp"].max() + 1))
    labels = label_sla_breach(cases, None)
    assert labels.sum() == 0
