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

**Status today.** The console makes **42** distinct calls. **3** have a
server-side counterpart, and one of those three is only a partial match.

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
| `acknowledgeSignal(id, actor)` | `Signal` | `POST /signals/:id/acknowledge` | **partial** |
| `muteSignal(id)` | `Signal` | `POST /signals/:id/mute` | to build |
| `listSignalEvents(id)` | `OperationalEvent[]` | `GET /signals/:id/events` | to build |
| `listSignalCategoryCounts()` | `{ category, count }[]` | `GET /signals/category-counts` | to build |

`SignalQuery` maps cleanly onto the backend's `listQuerySchema`: `search`,
`categories`, `severities`, `states`, `processIds`, `minConfidence`, `limit`
(default 50, max 200, rejected above rather than clamped).

**Why acknowledge is partial.** The frontend passes an `actor`; the endpoint
takes no body and records `acknowledgedBy = tenant.apiKeyId`. Under a BFF every
acknowledgement would be attributed to one shared key — which is exactly the
kind of audit record that is worse than none. Either the endpoint accepts an
actor from a trusted proxy, or acknowledgement waits for user auth. **Recommend
waiting**: this is the audit trail of an operator taking ownership.

### Events — `src/lib/api/events.api.ts`

| Frontend call | Returns | Endpoint | Status |
| --- | --- | --- | --- |
| `listEvents(query)` | `DataEnvelope<Paginated<OperationalEvent>>` | `GET /events` | to build |
| `getEvent(id)` | `OperationalEvent` | `GET /events/:id` | to build |
| `listRelatedEvents(id)` | `OperationalEvent[]` | `GET /events/:id/related` | to build |
| `getEventHistogram(query)` | `EventBucket[]` | `GET /events/histogram` | to build |
| `listEventFacets()` | `{ sources, types }` | `GET /events/facets` | to build |

Write-side ingestion (`POST /events`, `POST /webhooks/:source/:integrationId`)
is live, but the console never writes events — it only reads them. The read side
does not exist.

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
| `listProcesses(params)` | `ProcessSummary[]` | `GET /processes` | to build |
| `getProcess(id)` | `ProcessDetail` | `GET /processes/:id` | to build |
| `getProcessGraph(id)` | `ProcessGraph` | `GET /processes/:id/graph` | to build |
| `listProcessDomains()` | `string[]` | `GET /processes/domains` | to build |
| `listProcessOptions()` | `{ id, name, status }[]` | `GET /processes/options` | to build |

The backend has a `ProcessConfig` table and a deterministic prefix rule for
correlation, but no process *model*: no health score, no per-step contribution,
no topology. `ProcessSummary.healthScore` and `ProcessGraph` have no server-side
source today. This domain is blocked on the correlation engine, not merely
unimplemented — sequence it accordingly.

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
| `getOverviewKpis()` | `Metric[]` | `GET /overview/kpis` | to build |
| `getOperationalHealth()` | `OperationalHealth` | `GET /overview/health` | to build |
| `listEmergingRisks()` | `EmergingRisk[]` | `GET /overview/risks` | to build |
| `getEventVolume()` | `EventBucket[]` | `GET /overview/volume` | to build |

Every one of these is an aggregate over events, signals and processes. They are
the *last* thing to build, not the first: each is derivable once its inputs
exist, and building them early means building them twice. Note that
`/overview/volume` and `/events/histogram` are the same query with different
windows — implement one and parameterise it.

### Integrations — `src/lib/api/integrations.api.ts`

| Frontend call | Returns | Endpoint | Status |
| --- | --- | --- | --- |
| `listIntegrations(query)` | `Integration[]` | `GET /integrations` | to build |
| `getIntegration(id)` | `Integration` | `GET /integrations/:id` | to build |

The closest domain to shippable after signals. The backend already knows every
integration by handle (webhook routing resolves `:integrationId`), and ingestion
health — last event received, lag, failure rate — falls out of the events table
without any new model.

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
| `search(query)` | `SearchResult[]` | `GET /search?q=` | to build |

Federated across processes, signals, events, recommendations and simulations —
so it is only as good as the domains beneath it. Build it last, and give it a
per-group result cap so one noisy domain cannot crowd out the rest of the
palette.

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

## 4. Suggested order

1. **Transport** (§1.1, §1.2, §1.4) plus the BFF proxy (§1.5). One file, no new
   endpoints, and nothing else can be verified end to end until it is done.
2. **Signals.** Switch `signals.api.ts` to `http()` against the live endpoints.
   Three calls work immediately; the remaining three are small additions to an
   existing controller. This is the proof that the boundary holds.
3. **Integrations.** Second-cheapest, and it exercises a domain the frontend has
   never seen real data for.
4. **Events read side.** Requires the pagination decision (§1.3) first.
5. **User auth, RBAC, audit log** — unblocks acknowledge attribution, decisions
   and the whole organization domain.
6. **Correlation engine** → processes → recommendations → simulations.
7. **Overview and search** last, once their inputs are real.

Steps 1–3 are unblocked today. Everything from 5 down is sequenced by the
backend roadmap in `backend/README.md`, not by frontend readiness.
