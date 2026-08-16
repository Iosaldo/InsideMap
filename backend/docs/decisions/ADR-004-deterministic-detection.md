# ADR-004 — Deterministic detection before machine learning

**Status:** accepted · **Date:** 2026-08-15

## Context

"Anomaly detection" invites reaching for a model. At this stage that would be
premature for three independent reasons: there is no historical data to train on,
no labelled incidents to evaluate against, and no way to explain an individual
alert to the operator being woken by it.

Explainability is a product requirement here, not a preference. A signal that
cannot be decomposed into the measurements behind it is a signal nobody will act
on.

## Decision

Statistical tests only: a one-sample proportion test for error rates, EWMA
baselines with z-scores for latency, and a fixed-target compliance test with a
sustain requirement for SLAs.

Two gates on every detector — a minimum sample size, and a minimum *effect size*
independent of statistical significance.

Confidence is derived from the test statistic and then discounted by sample
adequacy, and capped below 1.0.

## Consequences

Good: every alert can be explained in one sentence with the numbers attached.
Behaviour is assertable against known values, so the detectors have real unit
tests. There are no training pipelines, no model versioning and no drift
monitoring to operate.

The effect-size gate is the one that earns its keep in production. With enough
traffic, a rise from 4.0% to 4.4% is statistically overwhelming and
operationally irrelevant; alerting on it is precisely why high-volume teams stop
reading their alerts.

Bad: these detectors cannot find multivariate or seasonal patterns. A process
that is legitimately slower every Monday morning will be flagged until a seasonal
baseline exists. Thresholds are hand-chosen and will need tuning against real
traffic.

When ML is added it should sit **beside** this layer, not replace it: proposing
candidate signals that the deterministic layer confirms, so that everything
reaching an operator still arrives with measurements attached.
