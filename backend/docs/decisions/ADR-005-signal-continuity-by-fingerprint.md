# ADR-005 — Signal continuity by fingerprint

**Status:** accepted · **Date:** 2026-08-15

## Context

Detection runs per window, triggered by arriving events. A problem lasting an
hour is therefore evaluated many times. The naive result is a new signal per
evaluation: twelve identical rows for one incident, each needing to be dismissed.
That is how monitoring consoles become noise, and it is the failure mode this
product exists to avoid.

The system also needs to know how long a condition has persisted — persistence is
an input to the risk score, and some detectors require a condition to be
sustained before reporting it at all.

## Decision

Each detector emits a `fingerprint` of `<detector>:<scopeKey>`, identifying the
**condition** rather than the occurrence. It deliberately excludes anything that
changes as an incident evolves — severity, confidence, measured values.

The engine upserts on `(organizationId, fingerprint)`. An update preserves
identity, detection time, and operator decisions: acknowledgement survives
re-detection. A signal whose fingerprint stops appearing is resolved.

Condition streaks are tracked separately from signals, in `detected_conditions`.
Detectors return a three-way result — `none`, `observed`, or `finding` — where
`observed` means the condition is present but not yet reportable.

## Consequences

Good: one incident is one row an operator watches change, with a duration that
means something. Acknowledging a signal is not undone by the next evaluation
five seconds later. Conditions that clear resolve themselves, so the console
reflects the present rather than accumulating history.

The `observed` result is what makes sustain gates possible at all. Without it, a
detector that waits for a second consecutive window would never record a first
one and could never fire — a bug that would have looked like "the SLA detector
just doesn't work" and been very hard to see.

Bad: a fingerprint scoped to `<detector>:<scope>` cannot distinguish two
genuinely different problems of the same kind in the same scope; they merge into
one signal. That is the right trade for now — an operator investigating elevated
errors on checkout does not benefit from two rows — but it will need revisiting
when correlation can attribute failures to distinct causes.

Resolved signals release their fingerprint so a recurrence opens a fresh signal
rather than reopening a closed one, which keeps `recurrence` meaningful.
