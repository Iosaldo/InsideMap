# Architecture

## The shape of the system

InsideMap is a **modular monolith with asynchronous workers**. One deployable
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

`EMBEDDED_WORKER=true` is the exception for hosts that cannot run a worker
process (Render Free has no worker plan). The API then starts the same
`EventWorkerService` loop on bootstrap. Consumer-group names are unique per
process, `handle` claims `pending` atomically, and a periodic reconciliation
re-enqueues DB rows that never made it onto the stream. The loop has no user
session, so each event is processed under that event's `app.organization_id`
(`runWithOrganizationRls`, never `rls_bypass`) — required once the database
role is `insidemap_app` without `BYPASSRLS`. Cross-tenant recovery lists
organization ids through a SECURITY DEFINER function, then reads events per
tenant. Free web services still sleep after 15 minutes idle — processing
pauses until the next request, then catches up. 512 MB is shared with HTTP, so
batch size and concurrency stay bounded. Rollback is `EMBEDDED_WORKER=false`.

## The layer that matters

```
src/
  domain/          ← pure. no framework, no I/O, no ORM types
    events/          canonical model, source adapters, idempotency
    detection/       statistics, baselines, detectors, scoring, engine
    signals/         signal, evidence, hypothesis
    processes/       correlation
    simulation/      the M/M/1 projection model
    accounts/        slug rules, account drafts
    shared/          small pure helpers
  ports/           ← interfaces describing everything outside the process
  infrastructure/  ← adapters: prisma/, redis/, memory/, crypto/, email/
  modules/         ← HTTP: controllers, guards, application services
  common/          ← errors, envelopes, middleware, guards
```

The dependency rule is one-directional: `modules` → `domain`, `infrastructure` →
`ports`, and **nothing** points into `infrastructure`. `domain` imports no
framework and performs no I/O, which is what allows the detection engine and the
projection model to be tested by constructing inputs directly rather than by
standing up a database.

`src/modules` holds one folder per HTTP surface: `accounts`, `auth` (including
`auth/oauth`), `events`, `health`, `ingestion`, `integrations`, `notifications`,
`organization`, `overview`, `processes`, `processing` (the worker),
`recommendations`, `signals` and `simulations`.

## Ports and adapters

Every port in `src/ports/index.ts` has a production implementation and an
in-memory one — twenty persistence ports plus the stream, grown from the original
six as the platform filled in.

| Port | Production | In-memory |
| --- | --- | --- |
| `EventRepository` | PostgreSQL via Prisma | `MemoryEventRepository` |
| `SignalRepository` | PostgreSQL via Prisma | `MemorySignalRepository` |
| `BaselineStore` | PostgreSQL via Prisma | `MemoryBaselineStore` |
| `ConditionStore` | PostgreSQL via Prisma | `MemoryConditionStore` |
| `ProcessConfigRepository` | PostgreSQL via Prisma | `MemoryProcessConfigRepository` |
| `ProcessRepository` | PostgreSQL via Prisma | `MemoryProcessRepository` |
| `RecommendationRepository` | PostgreSQL via Prisma | `MemoryRecommendationRepository` |
| `SimulationRepository` | PostgreSQL via Prisma | `MemorySimulationRepository` |
| `IntegrationRepository` | PostgreSQL via Prisma | `MemoryIntegrationRepository` |
| `WebhookRepository` | PostgreSQL via Prisma | `MemoryWebhookRepository` |
| `NotificationRepository` | PostgreSQL via Prisma | `MemoryNotificationRepository` |
| `SettingsRepository` | PostgreSQL via Prisma | `MemorySettingsRepository` |
| `ApiKeyRepository` | PostgreSQL via Prisma | `MemoryApiKeyRepository` |
| `AccountRepository` | PostgreSQL via Prisma | `MemoryAccountRepository` |
| `UserRepository` | PostgreSQL via Prisma | `MemoryUserRepository` |
| `SessionRepository` | PostgreSQL via Prisma | `MemorySessionRepository` |
| `FederatedAccountRepository` | PostgreSQL via Prisma | `MemoryFederatedAccountRepository` |
| `EmailVerificationRepository` | PostgreSQL via Prisma | `MemoryEmailVerificationRepository` |
| `PasswordResetRepository` | PostgreSQL via Prisma | `MemoryPasswordResetRepository` |
| `AuditLog` | PostgreSQL via Prisma | `MemoryAuditLog` |
| `EventStream` | Redis Streams | `MemoryEventStream` |

Two ports have one implementation each, and that is deliberate rather than an
omission:

- `EmailSender` — `NoopEmailSender`, which reports `delivered: false`. A no-op
  claiming success would make every flow that depends on delivery look finished
  while being a dead end. Callers read the flag and fall back to returning the
  link.
- `Encryptor` — AES-256-GCM over `ENCRYPTION_KEY`, for integration credentials at
  rest. Unset outside production it warns and uses an ephemeral key, so stored
  credentials do not survive a restart; in production the API refuses to boot
  rather than keeping provider secrets in plaintext.

The in-memory set is **a supported adapter, not a test mock**. It is selected by
`PERSISTENCE_DRIVER=memory` / `STREAM_DRIVER=memory` and runs the entire
application in one process.

That decision does real work. The end-to-end suite boots the actual application —
actual guards, actual parser, actual exception filter — and drives the actual
pipeline, so the tests exercise shipping code rather than a simplified stand-in.
`MemoryEventStream` deliberately reproduces Redis Streams *semantics*, not just
its interface: at-least-once delivery, explicit acknowledgement, a visible
redelivery count, and a visibility timeout after which an unacknowledged message
is reclaimed. A queue double that delivered exactly once would let every
at-least-once bug — the entire reason idempotency exists — pass the suite
untouched.

It is also why the default suite runs with no Postgres, no Redis and no Docker.
Redis stream reclaim and poison-message DLQ run in CI when `REDIS_URL` is set.
The cost that remains is stated in `security.md`: the Postgres adapters are
not covered by that suite.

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
    ├─ set app.organization_id for this event (never rls_bypass)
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

## The read layer

Everything the console reads beyond signals — the overview aggregates, the
process inventory, per-process detail, the process graph — is **computed from
`events` on request**, not stored. A stored health score is a cache with no
invalidation story, and a stale one is worse than none.

The consequence worth knowing: `unknown` is a first-class result. A process whose
collector has stopped reporting has no metrics to compute, and the read layer
says so rather than returning zero. Zero is a measurement; absence is not.

## The projection layer

`src/domain/simulation/queueing.ts` is an M/M/1 queue — one server, Poisson
arrivals, exponential service times. It is chosen because it is *legible*: every
number traces back to two observed quantities and one formula a reader can check.
An operator deciding whether to double traffic is better served by a simple model
whose assumptions are stated than by an opaque one they cannot argue with.

It sits in `domain` for the same reason detection does — no framework, no I/O, so
it is tested by constructing inputs. Nothing in that directory may be presented
as a measurement, and every result carries the assumptions it rests on.

## What is not here

- **The execution engine.** An approved recommendation records a decision;
  nothing applies it to a connected system.
- **The full correlation engine.** Process correlation is a deterministic prefix
  rule, stated as a rule and carrying no confidence score, precisely so it is not
  mistaken for one.
- **SSO, SCIM and WebAuthn.** Entitlements already expose `can(org, "sso"|"scim")`
  on enterprise. The protocol surfaces are not built.

See the README for the sequence.
