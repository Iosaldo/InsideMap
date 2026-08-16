# ADR-002 — Ports and adapters, with in-memory as a supported driver

**Status:** accepted · **Date:** 2026-08-15

## Context

The detection engine is the intellectual core: statistical tests, baseline
management, scoring, evidence assembly. It is also where correctness matters
most, because a false signal costs operator trust and a missed one costs an
incident.

Testing that logic through a database means every assertion pays for schema
setup, fixture loading and teardown. It makes tests slow, and slow tests get
written less carefully and eventually skipped.

There was also a hard constraint during initial development: no Docker, no
PostgreSQL and no Redis were available in the build environment. A design that
could only be verified with infrastructure could not have been verified at all.

## Decision

Express every external interaction as a port in `src/ports`, and implement each
one **twice** — against real infrastructure, and in memory.

The in-memory set is a first-class supported driver selected by
`PERSISTENCE_DRIVER=memory` / `STREAM_DRIVER=memory`, not a test fixture.

`MemoryEventStream` reproduces Redis Streams *semantics*: at-least-once delivery,
explicit acknowledgement, a visible redelivery count, and a visibility timeout
after which unacknowledged messages are reclaimed.

## Consequences

Good: the end-to-end suite boots the real application and drives the real
pipeline in seconds with no services running. The domain layer is provably free
of infrastructure coupling, because a second working implementation exists.
Anyone can run the whole system with `PERSISTENCE_DRIVER=memory` and no setup.

The semantic fidelity of the stream double is what makes this honest. A queue
that delivered exactly once would let every at-least-once bug — the entire reason
idempotency exists — pass the suite untouched.

Bad: two implementations of every port to keep in step. Behaviour can drift; the
mitigation is that both are written against the same interface and the same
tests describe the expected behaviour. The Postgres and Redis adapters remain
**unverified by automated tests** until an environment with those services runs
the suite — a contract test suite executed against both drivers is the correct
next step and is not yet written.
