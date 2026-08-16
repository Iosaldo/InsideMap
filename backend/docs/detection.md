# Detection and scoring

## Deterministic first

No machine learning. Every detector here is a statistical test whose behaviour
can be read off the source and asserted against known values. That is a
prerequisite, not a limitation: a platform that cannot reliably detect a doubled
error rate with a proportion test has no business training a model, and it has no
labelled data until the deterministic system has been running long enough to
produce some.

## Baselines

One EWMA per `(organization, scope, metric)` — mean and variance, O(1) state.
Chosen over a fixed window because the system tracks many series per tenant and
because EWMA degrades gracefully when events arrive irregularly, which they do.

Two behaviours are deliberate:

- **The first observation defines the baseline.** Blending it toward an initial
  mean of zero would make sample one look like an enormous spike.
- **Anomalous windows update at `ANOMALOUS_ALPHA` (0.02) instead of `0.2`.**
  Without this, a sustained incident walks the baseline up to meet it and the
  signal resolves itself while the problem is still happening. The observation is
  not discarded entirely, because a permanent step change *should* eventually be
  learned — just slowly enough that a human sees it first.

A baseline is not consulted until it has `MIN_BASELINE_OBSERVATIONS` (5) samples.
Below that, detectors stay silent rather than firing on the absence of history.

## Detectors

### Error-rate elevation

One-sample proportion test of the window's failure rate against the baseline
rate, with a Yates continuity correction.

Two gates, and the second is the one usually omitted:

- **Minimum sample (20 events).** Three failures out of four is a coin flip
  wearing an outage costume.
- **Minimum absolute increase (2 points).** With 5000 events, a rise from 4.0% to
  4.4% is statistically overwhelming and operationally meaningless. Alerting on
  it is why high-volume services drown in notifications nobody reads.

`retry` and `degraded` are **not** counted as failures. A retry that later
succeeds is not a failure, and counting it double-counts transient blips.

### Latency degradation

Window p95 against baseline p95, measured in baseline standard deviations. p95
rather than mean, because the mean hides exactly the tail users experience as
"the app is slow".

The baseline deviation is floored at 5% of its mean. A series that has been
unnaturally steady produces a near-zero deviation, and dividing by it turns a
one-millisecond wobble into an enormous z-score.

Throughput is carried as evidence because it discriminates between the two
leading explanations — steady throughput with rising latency points downstream,
rising both points at capacity. The hypothesis *ranking* shifts accordingly
rather than the hypothesis list changing.

### SLA breach risk

The only detector measuring against a promise rather than against history. A
process can be perfectly consistent and still be in breach, which is invisible to
every other detector.

Requires the breach to persist across two consecutive windows. A contractual
target is a sustained-performance claim, so one unlucky window is not a breach —
and paging someone for it destroys trust in the alert faster than it protects the
SLA.

## Confidence

Two separate things, deliberately not conflated:

- the **z-score** says how unlikely the observation is under the null hypothesis;
- the **sample size** says how much the z-score itself can be trusted.

A z of 4 computed from six events is not evidence of anything. So significance is
discounted by sample adequacy and pulled back toward 0.5:

```
confidence = 0.5 + (Φ(z) − 0.5) × min(1, n / 30)
```

0.5 means *"I cannot tell"*, which is a different claim from 0 (*"there is
nothing here"*). Confidence is capped below 1.0 — nothing is ever certain, and a
reported 1.0 invites treating it as fact.

## Risk score

```
finalScore = exp( Σ wᵢ · ln(xᵢ) )        weights: severity .35, confidence .30,
                                                  businessImpact .20, persistence .15
```

A **weighted geometric mean**, not the arithmetic product.

The product of four fractions collapses fast: four genuinely alarming 0.8s
multiply to 0.41, which ranks below a single mediocre factor and is not on a scale
anyone can reason about. The geometric mean keeps the result on the same 0–1 scale
as its inputs while preserving the property that matters — one low factor drags
the whole score down, unlike an arithmetic mean where three high factors hide a
fatal one.

This also matches the intent of the product specification, whose worked example
(0.8, 0.91, 0.72, 0.85 → 0.84) is **not** the arithmetic product of its own
inputs — that would be 0.45 — but is within rounding of their weighted geometric
mean.

Components are floored at 0.05 before aggregation. A geometric mean goes to zero
if any factor is zero, which would let an unpriced process (`businessImpact = 0`)
mask a critical, high-confidence failure.

Persistence is weighted lowest on purpose: it is necessarily smallest at the
moment of detection, and over-weighting it would systematically bury new
incidents — the ones where early action is worth the most.

Every component, and the weights used, are stored on the signal. A stored score
stays explainable after the weighting changes.

## Evidence and hypotheses

Separate types, because the boundary must not blur as the system grows.

**Evidence** is always something measured: a value, its baseline, the deviation,
when and where it was observed. **Hypotheses** are candidate explanations with
likelihoods, references to the evidence supporting and contradicting each, and a
`verificationStep` naming what a human would have to check.

The system never promotes a hypothesis to a cause. It only ever holds
correlational evidence, and a single confident "root cause" would be a claim it
cannot support.

## Business impact

`potentialImpact` is only given a currency figure when the organization has
configured a cost per failed operation. Otherwise it reports zero and the
operational statement carries the meaning ("approximately 15 operations failed in
this window").

Inventing a plausible-looking currency figure would be the single most damaging
thing this system could do to its own credibility.
