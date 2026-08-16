# Frontend ↔ backend contract

Every call the console makes, and the endpoint that has to answer it.

The console talks to a backend through exactly one layer, by design:

```
component → hook (query keys, cache) → *.api.ts → client.ts → mock | HTTP
```

Components never call `fetch`, so connecting a domain to the real API means
rewriting the body of its `*.api.ts` functions and nothing else. The hooks, the
cache keys, the optimistic updates and every component above them are untouched.
This document is the input to that rewrite.

**Base path.** The frontend defaults to `/api/v1`
(`NEXT_PUBLIC_API_URL` overrides it), which is already the backend's base path.
Every path below is relative to it.

**Status today.** The console makes **42** distinct calls. **27** have a
server-side counterpart and are wired to it. `acknowledgeSignal` is no longer a
partial match: user authentication exists, so the proxy forwards the signed-in
person's token and the audit log records their name.

The remaining 15 are blocked on domain models that do not exist yet — see §5.

---

## 1. Transport deltas

These are properties of `src/lib/api/client.ts`, so they are fixed once rather
than per endpoint. All five are live problems — the current `http()` helper
would mis-parse a real response today.

### 1.1 Success shape

The backend nests response metadata; the frontend's `DataEnvelope` keeps
`generatedAt` at the top level.

```jsonc
// backend                        // frontend DataEnvelope<T>
{ "data": {},                     { "data": {},
  "meta": {                         "partial": { … },
    "generatedAt": 1772000000000,   "generatedAt": 1772000000000 }
    "requestId": "…",
    "pagination": { … },
    "partial": { … } } }
```

`http()` currently returns the parsed body as `T`, so today every caller would
receive `{ data, meta }` where it expected `T`. It has to unwrap.

### 1.2 Error shape

The backend nests errors under `error`; `http()` reads `code` and `detail` at the
top level and will therefore always fall back to `request_failed`.

```jsonc
// backend                              // what http() looks for
{ "error": { "code": "not_found",       { "code": "…", "detail": "…" }
             "message": "…",
             "detail": "…",
             "requestId": "…" } }
```

### 1.3 Pagination model

This one is a genuine design difference, not a parse fix.

| | Frontend `Paginated<T>` | Backend |
| --- | --- | --- |
| Model | Offset — `page`, `pageSize` | Cursor — `nextCursor`, `hasMore`, `limit` |
| Total count | `total: number` | not returned |
| Position | `page` | opaque base64url cursor |

The backend's reasoning is sound and documented: offsets shift under concurrent
inserts, so a client reading page 2 of an append-heavy event table silently
re-reads or skips rows. The frontend, however, renders "1–50 of 1,204" and a page
number.

Three ways out, in order of preference:

1. **Frontend adopts cursors.** Correct, and the events surface is already
   virtualised and infinite-scroll shaped. Costs a rewrite of the events
   pagination UI, and loses the total count unless the backend returns an
   estimate alongside.
2. **Backend returns `total` in `meta.pagination`** and the frontend keeps
   cursors for position but shows an approximate count. Cheap, mostly honest —
   label it as approximate.
3. **Backend adds offset paging for non-event lists** where volume is bounded
   (audit, members). Avoids a rewrite where cursors buy nothing.

Nothing else in this document is blocked on the decision, but `/events` is.

### 1.4 Array query parameters

The backend takes repeatable filters as **comma-separated strings**
(`?severities=high,critical`), validated by a strict `z.enum`. `http()` has no
query serializer at all, and the filter types are arrays
(`SignalFilters.severities: Severity[]`). A serializer belongs in `client.ts`:
arrays join on `,`, `undefined` and empty arrays are omitted entirely — an empty
`?severities=` is a validation error, not "no filter".

### 1.5 Credentials

**This is the one that needs an architectural decision, not an implementation.**

The backend authenticates with `X-API-Key: iok_<prefix>_<secret>` and scopes
(`signals:read`, `signals:write`, `events:write`). A browser cannot hold that
key: anything shipped to the client is public, and this key carries write scope
across the whole organization.

The options:

- **A BFF.** Next route handlers under `/api/v1/*` proxy to the backend and hold
  the credential server-side. The console keeps calling same-origin, no CORS, no
  key in the bundle. Works today, without waiting for user auth to be built.
- **Wait for user auth.** JWT access/refresh is next on the backend roadmap;
  the console then sends a bearer token scoped to a *person*, which is what an
  audit log needs anyway.

The BFF is the right first move, and it does not become wasted work: when JWTs
arrive, the proxy forwards the user's token instead of injecting a key.

---

## 2. Endpoint map

Status legend: **live** — implemented and tested · **partial** — exists but does
not fully satisfy the caller · **to build**.

### Signals — `src/lib/api/signals.api.ts`

| Frontend call | Returns | Endpoint | Status |
| --- | --- | --- | --- |
| `listSignals(query)` | `Signal[]` | `GET /signals` | **live** |
| `getSignal(id)` | `Signal` | `GET /signals/:id` | **live** |
| `acknowledgeSignal(id, actor)` | `Signal` | `POST /signals/:id/acknowledge` | **live** |
| `muteSignal(id)` | `Signal` | `POST /signals/:id/mute` | **live** |
| `listSignalEvents(id)` | `OperationalEvent[]` | `GET /signals/:id/events` | **live** |
| `listSignalCategoryCounts()` | `{ category, count }[]` | `GET /signals/category-counts` | **live** |

`SignalQuery` maps cleanly onto the backend's `listQuerySchema`: `search`,
`categories`, `severities`, `states`, `processIds`, `minConfidence`, `limit`
(default 50, max 200, rejected above rather than clamped).

**Acknowledge now names a person.** The `actor` argument is still accepted and
still not sent — a name chosen by the client is not an audit record. The proxy
forwards the signed-in user's access token alongside the service credential, and
the endpoint reads the actor from the token. When no session is present the entry
names the credential, explicitly, rather than borrowing a person's name.

### Events — `src/lib/api/events.api.ts`

| Frontend call | Returns | Endpoint | Status |
| --- | --- | --- | --- |
| `listEvents(query)` | `DataEnvelope<Paginated<OperationalEvent>>` | `GET /events` | **live** |
| `getEvent(id)` | `OperationalEvent` | `GET /events/:id` | **live** |
| `listRelatedEvents(id)` | `OperationalEvent[]` | `GET /events/:id/related` | **live** |
| `getEventHistogram(query)` | `EventBucket[]` | `GET /events/histogram` | **live** |
| `listEventFacets()` | `{ sources, types, processIds }` | `GET /events/facets` | **live** |

Write-side ingestion (`POST /events`, `POST /webhooks/:source/:integrationId`)
was already live; the read side now exists beside it, behind a separate
`events:read` scope so a collector credential cannot read an organisation's
history and a console credential cannot inject events.

`EventQuery` → query params: `search`, `sources`, `processIds`, `types`,
`statuses`, `severities`, `from`, `to` (epoch ms), plus pagination per §1.3.

Two shape notes:

- `listRelatedEvents` is correlation-group membership. The backend already
  stores `correlationId` on every canonical event, so this is
  `WHERE correlationId = ? ORDER BY timestamp` — cheap, and it should return the
  group *ordered*, since the console renders it as a trace.
- The `partial` envelope on `listEvents` is not decoration. The mock reports
  `coverage: 0.97` with a named missing source, and the UI renders
  `PartialDataNotice` from it. The backend's `meta.partial` field already exists
  and is unused; ingestion lag per source (`ingestionLagMs`) is the natural way
  to populate it.

### Processes — `src/lib/api/processes.api.ts`

| Frontend call | Returns | Endpoint | Status |
| --- | --- | --- | --- |
| `listProcesses(params)` | `ProcessSummary[]` | `GET /processes` | **live** |
| `getProcess(id)` | `ProcessDetail` | `GET /processes/:id` | **live** |
| `getProcessGraph(id)` | `ProcessGraph` | `GET /processes/:id/graph` | blocked |
| `listProcessDomains()` | `string[]` | `GET /processes/domains` | **live** |
| `listProcessOptions()` | `{ id, name, status }[]` | `GET /processes/options` | **live** |

Health, throughput, latency, error rate and SLA compliance are now derived from
the event log at read time — by the same `computeObservations` that builds the
windows detectors judge, so a process page and the detector that fired on it
cannot disagree. `ProcessConfig` gained the declarative descriptors the console
needs (`slug`, `domain`, `owner`, `ownerTeam`, `description`).

**`ProcessGraph` remains blocked.** Topology, per-step contribution and
dependency edges are what the correlation engine produces; there is no honest
way to derive them from a prefix rule, and inventing a shape would be worse than
the gap.

`ProcessListParams.sort` is `{ key: keyof ProcessSummary, direction }`. Do not
map that to a free-text `?sort=` parameter: an allow-list of sortable columns is
the difference between an index scan and an injection surface.

### Recommendations — `src/lib/api/recommendations.api.ts`

| Frontend call | Returns | Endpoint | Status |
| --- | --- | --- | --- |
| `listRecommendations(query)` | `Recommendation[]` | `GET /recommendations` | to build |
| `getRecommendation(id)` | `Recommendation` | `GET /recommendations/:id` | to build |
| `listRecommendationEvidence(id)` | `Signal[]` | `GET /recommendations/:id/evidence` | to build |
| `recordDecision({ id, action, note, actor })` | `Recommendation` | `POST /recommendations/:id/decision` | to build |

`recordDecision` is the one mutation in the product that is deliberately **not**
optimistic — the console waits for the server. That asymmetry is a promise to the
operator, so the endpoint must be genuinely transactional: write the decision
record and the audit entry in one transaction, or write neither. It also needs a
real actor identity, so it is blocked on user auth for the same reason
acknowledge is.

### Simulations — `src/lib/api/simulations.api.ts`

| Frontend call | Returns | Endpoint | Status |
| --- | --- | --- | --- |
| `listSimulations()` | `Simulation[]` | `GET /simulations` | to build |
| `getSimulation(id)` | `Simulation` | `GET /simulations/:id` | to build |
| `getLeverLibrary()` | `ScenarioLever[]` | `GET /simulations/levers` | to build |
| `runSimulation(input)` | `Simulation` | `POST /simulations` | to build |
| `previewSimulation(input)` | projection | `POST /simulations/preview` | to build |

The queueing model currently lives in the frontend (`simulations.api.ts`, ~170
lines of it) and runs on every slider drag. Moving it server-side is not a
transcription:

- **`preview` must stay instant.** It fires continuously while a lever moves. A
  network round trip per drag is not acceptable, so either the model runs in both
  places (two implementations to keep in agreement — the failure mode is a
  preview that disagrees with the saved run) or preview stays client-side and
  only `runSimulation` persists.
- **Recommended:** keep the model in one place, server-side, and have the client
  debounce preview calls. One implementation, one set of assumptions, and the
  assumption list the UI renders comes from the same code that produced the
  numbers.

### Overview — `src/lib/api/overview.api.ts`

| Frontend call | Returns | Endpoint | Status |
| --- | --- | --- | --- |
| `getOverviewKpis()` | `Metric[]` | `GET /overview/kpis` | **live** |
| `getOperationalHealth()` | `OperationalHealth` | `GET /overview/health` | **live** |
| `listEmergingRisks()` | `EmergingRisk[]` | `GET /overview/risks` | **live** |
| `getEventVolume()` | `EventBucket[]` | `GET /overview/volume` | **live** |

Every one of these is an aggregate over the observations the process endpoints
already expose — nothing is measured a second time by a second code path, so the
KPI row and the process table cannot drift apart. `/overview/volume` and
`/events/histogram` share one bucketing function, parameterised by window and
bucket count.

### Integrations — `src/lib/api/integrations.api.ts`

| Frontend call | Returns | Endpoint | Status |
| --- | --- | --- | --- |
| `listIntegrations(query)` | `Integration[]` | `GET /integrations` | **live** |
| `getIntegration(id)` | `Integration` | `GET /integrations/:id` | **live** |

An integration is a **source that has delivered events**, so its state cannot go
stale: connected because events arrived, disconnected because they stopped. A
silent source reports `unknown` health, not `critical` — silence is an absence of
measurement, not a measurement of failure.

The trade-off, stated rather than hidden: a source configured but never used does
not appear, because there is nothing truthful to say about its health.

### Organization — `src/lib/api/organization.api.ts`

| Frontend call | Returns | Endpoint | Status |
| --- | --- | --- | --- |
| `getCurrentUser()` | `TeamMember` | `GET /me` | to build |
| `listOrganizations()` | `Organization[]` | `GET /organizations` | to build |
| `listMembers(query)` | `TeamMember[]` | `GET /members` | to build |
| `getPermissionMatrix()` | `PermissionRow[]` | `GET /permissions` | to build |
| `listAuditEntries(query)` | `Paginated<AuditEntry>` | `GET /audit` | to build |
| `listNotifications()` | `AppNotification[]` | `GET /notifications` | to build |
| `markNotificationRead(id)` | `AppNotification[]` | `POST /notifications/:id/read` | to build |
| `markAllNotificationsRead()` | `AppNotification[]` | `POST /notifications/read-all` | to build |
| `listApiKeys()` | `ApiKey[]` | `GET /api-keys` | to build |
| `listWebhooks()` | `Webhook[]` | `GET /webhooks` | to build |

The whole domain is downstream of user auth, RBAC and the audit log table, none
of which exist yet. `GET /me` is the natural first endpoint of that work — it is
what proves a session exists.

`listApiKeys` must return **prefixes only**. The backend stores SHA-256 hashes
and cannot return a secret even if asked, which is the correct behaviour; the
console's key list should show prefix, scopes, creation and last use.

### Search — `src/lib/api/search.api.ts`

| Frontend call | Returns | Endpoint | Status |
| --- | --- | --- | --- |
| `search(query)` | `SearchResult[]` | `GET /search?q=` | **live** (3 of 5 groups) |

Federated across processes, signals and events. Recommendations and simulations
join it when those domains exist — it is only as good as the domains beneath it.

Capped at five results per group, so an organisation with 40,000 events and six
processes still gets its processes back. Every result names the field it matched
on, so a hit that looks unrelated can be explained rather than eroding trust in
the palette. It requires read scope on **every** domain it searches: a partial
result would make an authorization gap read as an empty index.

---

## 3. Field deltas — `Signal`

The only pair where both sides exist today, and therefore the only place the
mapping can be verified rather than planned. Backend
`src/domain/signals/signal.ts` against frontend `src/types/signal.ts`.

**Backend returns, frontend has no field for:**

| Field | Note |
| --- | --- |
| `organizationId` | Strip at the boundary. The console is single-tenant per session; leaking a tenant id into client state invites it into a query param later. |
| `fingerprint` | Internal identity of the condition. Not useful to an operator. |
| `risk: RiskScore` | The decomposed score. **The frontend should adopt this** — the console renders `confidence` as a bare number, and the decomposition is exactly the "why is this ranked here" answer the product promises everywhere else. |
| `evidence[].metric`, `.value`, `.deviation` | Structured measurement behind the verbatim `measurement` string. Adopting these would let the UI render evidence charts without re-parsing text. |

**Type mismatches:**

| Field | Backend | Frontend | Resolution |
| --- | --- | --- | --- |
| `processId` | `string \| null` | `string` | Frontend must widen. Null is real: correlation has not resolved a process yet. Rendering that as an empty string produces a dead link to `/processes/`. |
| `evidence[].baseline` | `number \| null` | `number \| undefined` | Normalise `null → undefined` in the mapper, or widen the frontend type. Do not coerce to `0` — a missing baseline is not a baseline of zero, which is the same mistake as `unknown` vs `zero`. |

Everything else matches field for field, including `SignalCategory`,
`SignalState`, `Severity`, `Money` and the `Evidence` / `SignalHypothesis` split.
The vocabulary was mirrored deliberately and it held.

---

## 4. What the server side now returns that the console does not yet type

The read endpoints follow one rule the frontend types do not yet allow for:
**anything unmeasured is `null`, never a substituted zero, and a field whose
domain does not exist is absent rather than zero.**

| Field | Backend | Frontend today | Why |
| --- | --- | --- | --- |
| `healthScore`, `healthDelta` | `number \| null` | `number` | A process that reported nothing has unmeasurable health. Zero would invent a crisis; 100 would hide one. |
| `slaCompliancePct` | `number \| null` | `number` | An unmeasured obligation is not a met obligation. |
| `avgDurationMs`, `p95DurationMs` | `number \| null` | `number` | Null when nothing in the window reported a duration. |
| `lastEventAt` | `number \| null` | `number` | Null when the process has never been observed. |
| `errorRatePct` on an integration | `number \| null` | `number` | Null when the source delivered nothing to divide by. |
| `openRecommendations` | **absent** | `number` | The domain does not exist. An absent field is a question the client can decline to ask; a zero is an answer. |
| `healthContributions` | present on process detail | — | The decomposition behind the score, so the number can be argued with. Worth adopting. |
| `unmeasurableProcessIds` | present on overview health | — | Named rather than averaged in. Worth adopting. |
| `matchedOn` | present on every search result | — | Explains a hit that looks unrelated. Worth adopting. |

Widening these types is the frontend's side of the work. Coercing at the
boundary instead would move the lie into the API, which is the one place this
system has been careful to keep it out of.

Two more behaviours worth knowing before wiring up:

- **Every read endpoint is window-scoped** via `from` / `to` (epoch ms),
  defaulting to the last 24 hours and **rejecting** anything wider than 30 days
  rather than clamping it. The window bound is what makes it safe to aggregate in
  process — one implementation shared by both drivers, rather than hand-written
  aggregate SQL per driver that could disagree with the detectors.
- **New scopes.** `events:read` covers `/events/*`; `processes:read` covers
  `/processes/*`, `/overview/*` and `/integrations/*`; `/search` requires
  `processes:read` **and** `signals:read`. Keys issued before this change do not
  carry them — reseed, or add the scopes to the existing row.

---

## 5. What is still blocked, and on what

| Domain | Calls | Blocked on |
| --- | --- | --- |
| Recommendations | 4 | The domain model, and user auth for `recordDecision`'s actor |
| Simulations | 5 | The domain model, plus the preview-latency decision below |
| Organization (`/me`, members, permissions, audit, notifications, keys, webhooks) | 10 | User authentication, RBAC and the audit log table |
| `getProcessGraph` | 1 | The correlation engine — topology cannot be derived from a prefix rule |

That is 20 calls. None of them is blocked on effort alone: each needs a domain
model whose shape is a product decision, and the schema deliberately does not
sketch tables ahead of the code that reads them.

The one design question already visible in simulations: `previewSimulation`
fires continuously while a lever moves, so a network round trip per drag is not
acceptable. Either the model runs in two places — two implementations to keep in
agreement, whose failure mode is a preview that disagrees with the saved run — or
preview stays client-side and only `runSimulation` persists. Keeping one
implementation server-side and debouncing the client is the recommendation.

---

## 6. Suggested order

1. **Transport** (§1.1, §1.2, §1.4) plus the BFF proxy (§1.5). One file, no new
   endpoints, and nothing else can be verified end to end until it is done.
2. **Signals, events, processes, overview, integrations and search.** All six
   domains now have endpoints; switching them over is frontend work plus the
   type widening in §4. Signals first — it is the smallest, and it is the proof
   that the boundary holds.
3. **The pagination decision** (§1.3), which `/events` needs before its list can
   be wired.
4. **User auth, RBAC, audit log** — unblocks acknowledge attribution, decisions
   and the whole organization domain.
5. **Correlation engine** → process graph → recommendations → simulations.

Steps 1–3 are unblocked today. Everything from 4 down is sequenced by the backend
roadmap in `backend/README.md`, not by frontend readiness.
