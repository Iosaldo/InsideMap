# ADR-001 — Modular monolith with asynchronous workers

**Status:** accepted · **Date:** 2026-08-15

## Context

InsideMap spans ingestion, correlation, detection, recommendation, simulation and
execution. Written as separate services from the start, that is a dozen
deployables, a service mesh, distributed tracing as a prerequisite rather than an
improvement, and cross-service transactions for flows that are naturally atomic.

The domain boundaries are also not yet known with confidence. The correlation
engine is specified but unbuilt; whether it belongs with ingestion or with
detection is genuinely undecided.

## Decision

One deployable application with enforced internal module boundaries, plus a
separate worker process consuming from an event stream.

Boundaries are enforced by the dependency rule — `domain` imports no framework
and performs no I/O, `modules` depend on `domain`, and nothing depends on
`infrastructure` — and by every external interaction being expressed as a port.

The API/worker split is the one process boundary drawn now, because it separates
two genuinely different runtime profiles: request-latency-sensitive work from
bursty CPU-bound work.

## Consequences

Good: one migration path, one deploy, one log stream. Refactoring a boundary is
a compiler-checked change rather than an API version negotiation. Extraction
stays available — a module whose dependencies are all ports can become a service
by swapping the adapter.

Bad: the whole application scales as one unit, apart from the worker. Module
boundaries are enforced by review and by the dependency rule, not by the network,
so they can be violated by someone in a hurry. Both are acceptable at this stage;
the second is what code review is for.

Revisit when a specific module has a scaling profile the rest does not, or when
team boundaries make the shared deploy a bottleneck. Not before.
