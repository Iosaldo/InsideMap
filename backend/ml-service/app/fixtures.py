"""Synthetic event-log generator.

Produces reproducible process traces for development, tests and the Phase 3
golden set. The generator is deterministic given a seed, which is the only
thing that makes `expected == observed` assertions possible for a stochastic
system: a flaky seed is a flaky test.

Shape of the generated log:

  * One organisation, one process id ("checkout" by default).
  * N cases, each a sequence of events with activity, timestamp, duration.
  * A fraction of cases deliberately "stressed" with longer durations and a
    non-canonical variant — those are the cases the LightGBM delay model
    should flag as high-risk and PM4Py-style conformance should surface.
  * A time-of-day pattern on arrival rate so the anomaly detector has a
    rhythm to learn against, and we can inject injected spikes.

Nothing imported here depends on scikit-learn or lightgbm: the fixture must
be importable from the lightest-weight consumer (the HTTP test) without
pulling in the ML kernel.
"""

from __future__ import annotations

import hashlib
import math
import random
from dataclasses import dataclass
from typing import Iterable


DEFAULT_ACTIVITIES: tuple[str, ...] = (
    "ingest",
    "validate",
    "authorize",
    "execute",
    "settle",
    "notify",
)


@dataclass(frozen=True)
class SyntheticEvent:
    """Row in the generated log.

    Field names mirror the Node-side canonical event shape so test fixtures
    can be fed straight to `/predict/*` without a mapper.
    """

    id: str
    organization_id: str
    process_id: str
    correlation_id: str
    event_type: str
    outcome: str
    timestamp: int
    duration_ms: int

    def as_json(self) -> dict:
        return {
            "id": self.id,
            "organizationId": self.organization_id,
            "processId": self.process_id,
            "correlationId": self.correlation_id,
            "eventType": self.event_type,
            "outcome": self.outcome,
            "timestamp": self.timestamp,
            "durationMs": self.duration_ms,
        }


def generate_event_log(
    *,
    organization_id: str = "org_synth",
    process_id: str = "checkout",
    cases: int = 200,
    stressed_fraction: float = 0.15,
    anomaly_bucket: int | None = None,
    anomaly_multiplier: float = 4.0,
    start_ms: int = 1_760_000_000_000,
    seed: int = 42,
    activities: Iterable[str] = DEFAULT_ACTIVITIES,
) -> list[SyntheticEvent]:
    """Produces a list of events for `cases` traces.

    `stressed_fraction` controls how many cases deliberately miss an
    activity and run slower, which the delay model should learn to catch
    and PM4Py-style conformance should flag as a non-reference variant.

    `anomaly_bucket` injects a spike of traffic in the hour starting
    `start_ms + anomaly_bucket * HOUR_MS` — useful for the anomaly test.
    """

    activities = tuple(activities)
    if len(activities) < 2:
        raise ValueError("Need at least two activities to make a process.")

    rng = random.Random(seed)
    hour_ms = 60 * 60 * 1000
    events: list[SyntheticEvent] = []

    for case_index in range(cases):
        stressed = rng.random() < stressed_fraction
        correlation = f"case_{case_index:04d}"

        # Arrival time: a 24h cycle plus a case-level offset. The sinusoidal
        # pattern gives the anomaly detector a baseline to measure against.
        hour_of_day = case_index % 24
        baseline_offset = hour_ms * hour_of_day
        amplitude = 1.0 + 0.6 * math.sin(2 * math.pi * hour_of_day / 24)
        arrival = start_ms + baseline_offset + int(rng.random() * hour_ms / amplitude)

        trace = list(activities)
        if stressed:
            # Drop one middle activity to produce a non-canonical variant.
            if len(trace) > 3:
                skip = rng.randint(1, len(trace) - 2)
                trace.pop(skip)

        cursor = arrival
        for activity_index, activity in enumerate(trace):
            # Nominal durations by activity, scaled up for stressed cases.
            base_duration = 500 + activity_index * 300
            jitter = rng.gauss(0, 150)
            stress_multiplier = 2.8 if stressed else 1.0
            duration = max(50, int((base_duration + jitter) * stress_multiplier))

            outcome = "success"
            # The last step of a stressed case has a decent chance of failing.
            if stressed and activity == trace[-1] and rng.random() < 0.35:
                outcome = "failure"

            events.append(
                SyntheticEvent(
                    id=f"evt_{case_index:04d}_{activity_index}",
                    organization_id=organization_id,
                    process_id=process_id,
                    correlation_id=correlation,
                    event_type=activity,
                    outcome=outcome,
                    timestamp=cursor,
                    duration_ms=duration,
                )
            )
            cursor += duration + rng.randint(100, 500)

    if anomaly_bucket is not None:
        # Inject extra events into one specific hour: enough to put that
        # bucket well outside the baseline variance so the anomaly score
        # for it is unambiguously > 0.5.
        base_spike = start_ms + anomaly_bucket * hour_ms
        extra = int(anomaly_multiplier * max(1, cases // 24))
        for i in range(extra):
            correlation = f"spike_{anomaly_bucket}_{i:03d}"
            cursor = base_spike + rng.randint(0, hour_ms - 1)
            for activity_index, activity in enumerate(activities):
                duration = 500 + activity_index * 100
                events.append(
                    SyntheticEvent(
                        id=f"evt_spike_{anomaly_bucket}_{i:03d}_{activity_index}",
                        organization_id=organization_id,
                        process_id=process_id,
                        correlation_id=correlation,
                        event_type=activity,
                        outcome="success",
                        timestamp=cursor,
                        duration_ms=duration,
                    )
                )
                cursor += duration + rng.randint(50, 150)

    events.sort(key=lambda event: (event.timestamp, event.id))
    return events


def fingerprint_events(events: list[SyntheticEvent]) -> str:
    """SHA-256 over the deterministic serialisation of the log.

    Used in model-metadata so a retraining run that happens to see the same
    data produces the same fingerprint, and a change in training data makes
    the fingerprint change — the audit question 'did this model see
    different data than that one?' becomes a string comparison.
    """

    digest = hashlib.sha256()
    for event in events:
        digest.update(
            f"{event.correlation_id}|{event.event_type}|{event.timestamp}|{event.duration_ms}|{event.outcome}\n".encode(
                "utf-8"
            )
        )
    return digest.hexdigest()
