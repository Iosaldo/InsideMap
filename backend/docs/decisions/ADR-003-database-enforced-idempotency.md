# ADR-003 — Idempotency enforced by the database

**Status:** accepted · **Date:** 2026-08-15

## Context

Every webhook provider re-delivers. Stripe retries on any non-2xx, GitHub retries
on timeout, and queue-based collectors are at-least-once by design. Redis Streams,
which this system uses internally, is also at-least-once. Duplicate delivery is
the expected case, not the error case.

Some sources supply no stable event identifier at all.

## Decision

An idempotency key of `sha256(organizationId + source + sourceEventId)`, enforced
by a **unique index** on `(organizationId, idempotencyKey)`. Ingestion attempts
the insert and treats a unique violation as "already seen", returning the
existing event.

When no source event id exists, fall back to a digest of the semantically
meaningful fields — type, entity, timestamp and payload — serialised with sorted
keys at every depth. The basis used is recorded on the event.

## Consequences

Good: correct under concurrency. A `SELECT` then `INSERT` is a race, and
concurrent redeliveries lose it often enough to matter. Hashing gives the index a
fixed width regardless of how long a provider's identifiers are, and avoids
duplicating identifiers that may themselves be sensitive across an index. Scoping
to the organization means two tenants receiving the same provider event cannot
collide.

The deterministic serialiser matters: `JSON.stringify` preserves insertion order,
so two structurally identical payloads arriving with different key ordering would
otherwise produce different digests and defeat the fallback entirely.

Bad: the content-digest fallback is a genuinely weaker guarantee. Two distinct
events identical in type, entity, timestamp *and* payload are indistinguishable
to us and will collapse into one. That is deliberate — widening the basis, for
instance by dropping the payload, would silently discard real events, which is
the worse failure. Sources are encouraged to supply an event id.

Hashing also means the key is not human-readable when debugging; the basis field
and the original `sourceEventId` column compensate.
