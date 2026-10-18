"""Reproducibility of the synthetic event-log generator.

The generator is the test-suite's ground truth; a flaky seed would make
every downstream assertion flaky. Four properties:

  * Same seed → identical fingerprint.
  * Different seeds → different fingerprints (otherwise the seed is a lie).
  * `anomaly_bucket` really injects a traffic spike in that hour.
  * `stressed_fraction` really produces a non-canonical variant.
"""

from __future__ import annotations

from collections import Counter

from app.fixtures import fingerprint_events, generate_event_log


def test_same_seed_produces_identical_log():
    first = generate_event_log(cases=50, seed=42)
    second = generate_event_log(cases=50, seed=42)
    assert fingerprint_events(first) == fingerprint_events(second)


def test_different_seed_produces_different_log():
    a = generate_event_log(cases=50, seed=1)
    b = generate_event_log(cases=50, seed=2)
    assert fingerprint_events(a) != fingerprint_events(b)


def test_anomaly_bucket_raises_event_count_in_that_hour():
    events = generate_event_log(
        cases=50,
        anomaly_bucket=3,
        anomaly_multiplier=6.0,
        seed=7,
    )
    hour_ms = 60 * 60 * 1000
    start = events[0].timestamp - events[0].timestamp % hour_ms
    buckets = Counter((event.timestamp - start) // hour_ms for event in events)
    # The injected bucket should carry visibly more traffic than any other.
    spike_count = buckets[3]
    others = [count for bucket, count in buckets.items() if bucket != 3]
    assert spike_count > max(others)


def test_stressed_fraction_produces_variants():
    """Non-canonical variants exist when stressed_fraction > 0."""

    events = generate_event_log(cases=100, stressed_fraction=0.4, seed=99)
    activity_sequences = Counter()
    by_case: dict[str, list[str]] = {}
    for event in events:
        by_case.setdefault(event.correlation_id, []).append(event.event_type)
    for sequence in by_case.values():
        activity_sequences[tuple(sequence)] += 1
    assert len(activity_sequences) >= 2
