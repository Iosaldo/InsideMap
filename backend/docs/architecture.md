# Architecture

## The shape of the system

InsightOS is a **modular monolith with asynchronous workers**. One deployable
application, split into domain modules with explicit boundaries, plus a separate
worker process consuming from an event stream.

```
                      ┌──────────────┐
  provider webhook ──▶│              │
  first-party event ─▶│  API process │──▶ PostgreSQL (system of record)
                      │              │──▶ Redis Stream
                      └──────────────┘          │
                                                ▼
                                        ┌──────────────┐
                                        │    Worker    │
                                        │   process    │
                                        └──────────────┘
                                                │
                                    detection ──┤
                                    scoring   ──┤──▶ PostgreSQL (signals)
                                    evidence  ──┘
```

The API and the worker are the same image with different entrypoints. They are
split at runtime because detection is bursty and CPU-bound: running it inside the
request process would let a spike in event volume add latency to ingestion, and
the two scale on different signals — request rate versus queue depth.

## The layer that matters

```
src/
  domain/          ← pure. no framework, no I/O, no ORM types
    events/          canonical model, source adapters, idempotency
    detection/       statistics, baselines, detectors, scoring, engine
    signals/         signal, evidence, hypothesis
    processes/       correlation
  ports/           ← interfaces describing everything outside the process
  infrastructure/  ← adapters: prisma/, redis/, memory/
  modules/         ← HTTP: controllers, guards, application services
  common/          ← errors, envelopes, middleware, guards
```

The dependency rule is one-directional: `modules` → `domain`, `infrastructure` →
`ports`, and **nothing** points into `infrastructure`. `domain` imports no
framework and performs no I/O, which is what allows the detection engine to be
tested by constructing inputs directly rather than by standing up a database.

## Ports and adapters

Every port in `src/ports/index.ts` has two implementations:

| Port               | Production            | In-memory                |
| ------------------ | --------------------- | ------------------------ |
| `EventRepository`  | PostgreSQL via Prisma | `MemoryEventRepository`  |
| `SignalRepository` | PostgreSQL via Prisma | `MemorySignalRepository` |
| `BaselineStore`    | PostgreSQL via Prisma | `MemoryBaselineStore`    |
| `ConditionStore`   | PostgreSQL via Prisma | `MemoryConditionStore`   |
| `EventStream`      | Redis Streams         | `MemoryEventStream`      |
| `ApiKeyRepository` | PostgreSQL via Prisma | `MemoryApiKeyRepository` |

The in-memory set is **a supported adapter, not a test mock**. It is selected by
`PERSISTENCE_DRIVER=memory` / `STREAM_DRIVER=memory` and runs the entire
pipeline in one process.

That decision does real work. The end-to-end suite boots the actual application —
actual guards, actual parser, actual exception filter — and drives the actual
pipeline, so the tests exercise shipping code rather than a simplified stand-in.
`MemoryEventStream` deliberately reproduces Redis Streams *semantics*, not just
its interface: at-least-once delivery, explicit acknowledgement, a visible
redelivery count, and a visibility timeout after which an unacknowledged message
is reclaimed. A queue double that delivered exactly once would let every
at-least-once bug — the entire reason idempotency exists — pass the suite
untouched.

## The event pipeline

```
  request
    │
    ├─ authenticate         API key (hashed, prefix-indexed) or HMAC signature
    ├─ rate limit           per organization
    ├─ normalize            source adapter → CanonicalEvent
    ├─ validate             schema, timestamp plausibility, payload size
    ├─ derive tenancy       from the credential, never from the body
    ├─ derive idempotency   sha256(org + source + sourceEventId)
    ├─ persist              INSERT … unique (organizationId, idempotencyKey)
    └─ publish              only if the insert created a row
                              │
  worker ─────────────────────┘
    ├─ load the event
    ├─ build a 5-minute window over its scope
    ├─ run detectors against baselines
    ├─ advance condition streaks
    ├─ score, attach evidence, dedupe by fingerprint
    ├─ resolve signals whose condition disappeared
    └─ fold observations into baselines (damped if anomalous)
```

Two orderings in that list are load-bearing and easy to get backwards:

**Persist before publish.** The database is the system of record. An event that
is durable but not yet queued is recoverable; one that is queued but not stored
is data loss.

**Detect before updating baselines.** A baseline updated first already contains
the anomaly it is supposed to be the comparison for. And when a window does
produce a finding, the baseline update is damped (`ANOMALOUS_ALPHA`) so an
ongoing incident cannot walk "normal" up to meet it and resolve itself while the
problem is still happening — the classic failure of naive adaptive thresholds.

## Continuity

A problem lasting an hour is **one** signal an operator watches, not twelve
identical ones they dismiss. Each detector emits a `fingerprint` —
`<detector>:<scopeKey>` — that identifies the *condition*, not the occurrence.
The engine upserts on it, preserving id, detection time, and operator decisions
like acknowledgement, and resolves signals whose fingerprint stops appearing.

Detectors return one of three results, and the middle one is the interesting
case:

- `none` — nothing here
- `observed` — the condition is present but not yet reportable (a sustain gate
  is unmet)
- `finding` — report it

Without `observed`, a detector that waits for a second consecutive window would
never record a first one and could never fire at all.

## What is not here

The first slice covers ingestion through signals. Recommendations, simulations,
the execution engine and the full correlation engine are **not** implemented,
and their tables are not in the schema. An unused table with a guessed shape is
a migration to undo later, not a head start. See the README for the sequence.
