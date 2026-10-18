"""Feature engineering from the shared `CanonicalEvent` list.

Produces three artefact types, each used by one downstream model:

  * `case_table` — one row per case (correlation_id), with aggregate
    features: number of events, elapsed time, failure count, last
    activity, inferred total duration. Feeds the LightGBM delay predictor.
  * `bucket_series` — hourly (or N-minute) event-rate series. Feeds the
    anomaly detector and the forecaster.
  * `variants` — ordered activity-tuples per case, with their frequency.
    Feeds the lightweight conformance checker.

Pure functions over the request payload, no I/O. Each returns a pandas
DataFrame (or a dict for the aggregate structures), so the training script
and the HTTP endpoints share one preprocessor and cannot drift apart.
"""

from __future__ import annotations

from collections import Counter
from typing import Iterable

import numpy as np
import pandas as pd

from .types import CanonicalEvent


FAILURE_OUTCOMES = frozenset({"failure", "timeout"})


def events_to_dataframe(events: Iterable[CanonicalEvent]) -> pd.DataFrame:
    """Materialises the request payload as a tidy DataFrame.

    Boundary rules:
      * `duration_ms` left as NaN when the source did not report one — a
        zero would drag every average toward zero, as the Node service's
        processes module documents in its `events-with-nulls` behaviour.
      * `timestamp` is normalised to a nullable `datetime64[ns, UTC]` so
        pandas can group by hour without re-parsing on every call.
    """

    rows = [
        {
            "id": event.id,
            "organization_id": event.organization_id,
            "process_id": event.process_id,
            "correlation_id": event.correlation_id,
            "event_type": event.event_type,
            "outcome": event.outcome.value,
            "timestamp": event.timestamp,
            "duration_ms": event.duration_ms,
        }
        for event in events
    ]
    if not rows:
        return pd.DataFrame(
            columns=[
                "id",
                "organization_id",
                "process_id",
                "correlation_id",
                "event_type",
                "outcome",
                "timestamp",
                "duration_ms",
            ]
        )

    frame = pd.DataFrame(rows)
    frame["timestamp_dt"] = pd.to_datetime(frame["timestamp"], unit="ms", utc=True)
    frame["duration_ms"] = pd.to_numeric(frame["duration_ms"], errors="coerce")
    frame["is_failure"] = frame["outcome"].isin(FAILURE_OUTCOMES)
    return frame.sort_values(["correlation_id", "timestamp"]).reset_index(drop=True)


def build_case_table(frame: pd.DataFrame, now_ms: int) -> pd.DataFrame:
    """One row per case with features the delay predictor consumes.

    Features:
      * event_count — depth of the prefix observed so far.
      * elapsed_ms — now minus first-event timestamp. Serves as the
        running age of an in-flight case.
      * total_duration_ms — sum of durations observed so far. Nullable;
        cases whose adapter reports no duration contribute 0 here but
        the dedicated `has_durations` flag lets the model learn that.
      * failure_count — events already failed, strong signal for risk.
      * stages_observed — count of distinct event_types.
      * mean_gap_ms — mean inter-event gap, a proxy for throughput.
      * last_activity — the most recent event_type (one-hot encoded by
        LightGBM categorical support).
    """

    if frame.empty:
        return pd.DataFrame(
            columns=[
                "case_id",
                "process_id",
                "event_count",
                "elapsed_ms",
                "total_duration_ms",
                "failure_count",
                "stages_observed",
                "mean_gap_ms",
                "last_activity",
                "has_durations",
            ]
        )

    def summarise(group: pd.DataFrame) -> pd.Series:
        timestamps = group["timestamp"].to_numpy()
        gaps = np.diff(timestamps) if timestamps.size > 1 else np.array([], dtype=np.int64)
        durations = group["duration_ms"].dropna()
        return pd.Series(
            {
                "process_id": group["process_id"].iloc[-1] or "",
                "event_count": int(len(group)),
                "elapsed_ms": int(max(0, now_ms - int(timestamps[0]))),
                "total_duration_ms": float(durations.sum()) if not durations.empty else 0.0,
                "failure_count": int(group["is_failure"].sum()),
                "stages_observed": int(group["event_type"].nunique()),
                "mean_gap_ms": float(gaps.mean()) if gaps.size > 0 else 0.0,
                "last_activity": str(group["event_type"].iloc[-1]),
                "has_durations": bool(not durations.empty),
            }
        )

    grouped = frame.groupby("correlation_id", sort=False).apply(summarise, include_groups=False)
    grouped = grouped.reset_index().rename(columns={"correlation_id": "case_id"})
    return grouped


def build_bucket_series(
    frame: pd.DataFrame, bucket_minutes: int
) -> pd.DataFrame:
    """Equal-width time buckets with event counts and failure counts.

    Empty buckets *inside* the observed window are filled with zero: the
    forecaster and the anomaly detector both want a dense series, and the
    Node side's convention of 'omit empty hours' only applies to UI
    rendering, not to numeric modelling.
    """

    if frame.empty:
        return pd.DataFrame(columns=["bucket_start_ms", "total", "failures"])

    bucket_ms = bucket_minutes * 60 * 1000
    frame = frame.copy()
    frame["bucket_start_ms"] = (frame["timestamp"] // bucket_ms) * bucket_ms

    grouped = (
        frame.groupby("bucket_start_ms", sort=True)
        .agg(total=("id", "count"), failures=("is_failure", "sum"))
        .reset_index()
    )

    min_bucket = int(grouped["bucket_start_ms"].min())
    max_bucket = int(grouped["bucket_start_ms"].max())
    full_index = np.arange(min_bucket, max_bucket + bucket_ms, bucket_ms, dtype=np.int64)
    dense = pd.DataFrame({"bucket_start_ms": full_index}).merge(
        grouped, on="bucket_start_ms", how="left"
    )
    dense[["total", "failures"]] = dense[["total", "failures"]].fillna(0).astype(int)
    return dense


def build_variants(frame: pd.DataFrame) -> list[tuple[tuple[str, ...], int]]:
    """Groups cases by their activity-sequence (variant).

    Returned sorted by frequency descending so the first variant is the
    reference (modal) path. Nothing is 'correct' — the most common
    sequence is what every other sequence is compared against.
    """

    if frame.empty:
        return []

    variants = Counter()
    for _, group in frame.groupby("correlation_id", sort=False):
        activities = tuple(group.sort_values("timestamp")["event_type"].astype(str).tolist())
        variants[activities] += 1

    return sorted(variants.items(), key=lambda item: (-item[1], item[0]))


def label_sla_breach(
    case_table: pd.DataFrame,
    sla_target_ms: int | None,
) -> pd.Series:
    """Training-time label: did this case breach the SLA?

    `has_durations` cases get the honest `total_duration_ms` compared to
    the target. Cases with no durations fall back to `elapsed_ms`, which
    is at least a lower bound and the only signal we have.
    """

    if sla_target_ms is None:
        return pd.Series(np.zeros(len(case_table), dtype=np.int8), index=case_table.index)

    duration = case_table["total_duration_ms"].where(
        case_table["has_durations"], case_table["elapsed_ms"]
    )
    return (duration > sla_target_ms).astype(np.int8)
