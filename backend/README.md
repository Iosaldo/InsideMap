# InsightOS — Backend

Preventive process intelligence. The system observes operational events, detects
degradation from evidence, and explains what it found.

The governing principle, and the reason for most of the design decisions here:

> Events provide evidence. Algorithms detect signals. Analysis estimates risk.
> Humans make the important decisions.

Nothing in this system presents an inference as a fact. Every signal carries the
measurements it rests on, every confidence is bounded below 1.0, and no monetary
impact is reported unless someone configured a cost basis.

## Status

The ingestion pipeline is **implemented and tested end to end**:

```
webhook / API event → validate → normalize → idempotency → store → queue
  → worker → detect → score → evidence → signal → read back via API
```

The **read API the console needs** is built on top of it: events, processes,
overview, integrations and search, alongside signals. Every figure is derived
from the event log at read time by the same `computeObservations` the detectors
use, so a process page and the detector that fired on it cannot disagree about
what happened — there is no summary table to fall out of date.

**176 tests pass** across 12 files, with no infrastructure required. That
includes the full pipeline driven through real HTTP, tenant isolation,
idempotency under tenfold redelivery, webhook signature forgery and replay,
worker retry and dead-lettering, and the read API's bounds, scopes and
cursor paging.

Not yet built: user/JWT authentication, RBAC, the full correlation engine (and
therefore process topology), recommendations, simulations, and the execution
engine. Their tables are deliberately absent from the schema — an unused table
with a guessed shape is a migration to undo later, not a head start.

## Quick start

No Docker, no database, no Redis:

```bash
npm install
PERSISTENCE_DRIVER=memory STREAM_DRIVER=memory npm run dev
```

The memory driver starts empty, including of credentials, so it issues a
development API key at boot and logs it. Copy that line — it is the only way to
authenticate against a store that has no seed script.

```bash
npm test
```

The real stack:

```bash
cp .env.example .env
docker compose up
npm run db:seed        # prints an API key, once
```

## What is worth looking at

| Path | Why |
| --- | --- |
| [`src/domain/detection/`](src/domain/detection) | The statistical core: EWMA baselines, three detectors, explainable scoring |
| [`src/domain/analytics/health.ts`](src/domain/analytics/health.ts) | Why a silent collector scores `unknown` rather than 100, and why health is a geometric mean |
| [`src/domain/detection/scoring.ts`](src/domain/detection/scoring.ts) | Weighted geometric mean, and why the arithmetic product is wrong |
| [`src/domain/events/idempotency.ts`](src/domain/events/idempotency.ts) | Key derivation and the content-digest fallback |
| [`src/ports/index.ts`](src/ports/index.ts) | Every external interaction, as an interface |
| [`src/modules/auth/`](src/modules/auth) | API keys, HMAC verification, tenant derivation |
| [`test/vertical-slice.e2e-spec.ts`](test/vertical-slice.e2e-spec.ts) | The whole pipeline, asserted through HTTP |

## Documentation

- [Architecture](docs/architecture.md) — layers, ports, the pipeline, and the two
  orderings that are load-bearing
- [Detection and scoring](docs/detection.md) — the statistics, and why each gate
  exists
- [Security](docs/security.md) — tenancy, credentials, signatures, and a frank
  list of known gaps
- [API](docs/api.md) — endpoints, envelopes, error codes
- [Frontend contract](../docs/frontend-backend-contract.md) — every console call
  mapped to the endpoint that answers it, and what is still blocked
- [Development](docs/development.md) — how to work on it, including traps that
  have already caused real bugs
- Decisions: [ADR-001 modular monolith](docs/decisions/ADR-001-modular-monolith.md) ·
  [ADR-002 ports and adapters](docs/decisions/ADR-002-ports-and-adapters.md) ·
  [ADR-003 idempotency](docs/decisions/ADR-003-database-enforced-idempotency.md) ·
  [ADR-004 deterministic detection](docs/decisions/ADR-004-deterministic-detection.md) ·
  [ADR-005 signal continuity](docs/decisions/ADR-005-signal-continuity-by-fingerprint.md)

## A few decisions, briefly

**Ports and adapters, with in-memory as a supported driver.** Every port has a
production implementation and an in-memory one. The in-memory stream reproduces
Redis Streams *semantics* — at-least-once, explicit ack, redelivery count,
visibility timeout — not just its interface, because a queue double that
delivered exactly once would let every at-least-once bug pass the suite untouched.

**Idempotency belongs to the database.** A `SELECT` then `INSERT` is a race, and
concurrent webhook redeliveries lose it. A unique index on
`(organizationId, idempotencyKey)` is the actual guarantee.

**Detect before updating baselines, and damp the update when anomalous.**
Otherwise a sustained incident walks the baseline up to meet it and the signal
resolves itself while the problem is still happening.

**Two gates on every detector.** A minimum sample size, and a minimum *effect
size* independent of statistical significance. The second is the one usually
omitted, and it is why high-volume services drown in alerts nobody reads.

**Signals have continuity.** A fingerprint identifies the condition, not the
occurrence, so an hour-long problem is one row an operator watches — and their
acknowledgement is not undone by the next evaluation.

**SHA-256 for API keys, not Argon2.** Argon2 makes guessing low-entropy passwords
expensive. A 160-bit random key is already infeasible to guess, and a memory-hard
KDF on every ingestion request is a self-inflicted denial of service. User
passwords will use Argon2.

## Known limitations

Stated here rather than left to be found:

- The **Postgres and Redis adapters are not covered by automated tests**. No
  database or Redis was available in the environment where this was built. They
  typecheck, compile and are written against the same ports; they have not been
  executed. A contract suite run against both drivers is the right next step.
- **Rate limiting is per-process**, so with N replicas the effective limit is N×.
  It needs a Redis counter before horizontal scaling.
- **No audit log table yet**, though authentication events and operator decisions
  should be recorded.
- **Process correlation is a deterministic prefix rule**, not the full
  correlation engine. It is stated as a rule and carries no confidence score,
  precisely so it is not mistaken for one.
- **Read-side aggregates are computed in process**, from the window's events,
  rather than as per-driver aggregate SQL. That is what keeps one implementation
  shared by Postgres and memory — and what keeps the console's numbers and the
  detectors' numbers from being computed twice by two code paths that can
  disagree. It is sound only while the window is bounded, so it is: 30 days,
  rejected rather than clamped. Moving the heaviest aggregates into SQL is the
  right change once volume demands it, and the tests will not have to change.

## Next

1. User authentication — JWT with refresh rotation, Argon2 password hashing
2. RBAC across the five roles, enforced centrally
3. Audit logging
4. The correlation engine, with relationship types and confidence
5. Recommendations, with the human approval workflow
6. Simulations
7. The execution engine, with retries and a dead-letter queue
8. OpenTelemetry traces and metrics
