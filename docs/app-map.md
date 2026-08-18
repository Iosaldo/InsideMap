# InsightOS — app map

What exists, what backs it, and what guards it. One table per surface, so a
question like "where does the signals console get its data, and who may see it"
is answered by reading a row rather than by grepping two codebases.

Three columns matter and are kept honest:

- **Data today** — `mock` means the screen renders from `src/mocks` and no API
  call leaves the browser. Saying so is the point: a map that lists an endpoint
  the console does not call is worse than no map.
- **API** — the endpoint that serves (or will serve) the screen.
- **Tables** — where the data lives once it is real.

---

## Console routes

Every route below is protected. `src/middleware.ts` redirects an unauthenticated
visitor to `/login`, and `src/app/(app)/layout.tsx` re-checks on the server. The
`/login` page and the three `/api/auth/*` handlers are the only public paths.

| Route | Screen | Data today | API | Tables |
|---|---|---|---|---|
| `/login` | Sign-in | live | `POST /auth/login`, `POST /auth/refresh` | `users`, `memberships`, `sessions`, `audit_log` |
| `/dashboard` | Operational health, KPIs, emerging risks | mock | *planned* `GET /overview` | derived from `events`, `signals`, `baselines` |
| `/processes` | Process inventory | mock | *planned* `GET /processes` | `process_configs` (+ derived metrics from `events`) |
| `/processes/[id]` | One process: stages, dependencies, series | mock | *planned* `GET /processes/:id` | `process_configs`, `process_nodes`, `process_edges`, `process_dependencies` |
| `/process-map` | Cross-process graph | mock | *planned* `GET /processes/graph` | `process_nodes`, `process_edges` |
| `/events` | Event timeline and inspector | mock | *planned* `GET /events` | `events` |
| `/signals` | Signal console | mock | **`GET /signals`** | `signals`, `signal_evidence`, `signal_hypotheses` |
| `/signals/[id]` | Signal detail: evidence, hypotheses | mock | **`GET /signals/:id`**, **`POST /signals/:id/acknowledge`** | `signals`, `signal_evidence`, `signal_hypotheses` |
| `/recommendations` | Recommendation queue | mock | *planned* `GET /recommendations` | `recommendations`, `recommendation_*` |
| `/recommendations/[id]` | Proposal, evidence, decision trail | mock | *planned* `GET /recommendations/:id` | `recommendations`, `recommendation_steps`, `recommendation_risks`, `recommendation_projected_metrics`, `recommendation_decisions`, `recommendation_signals` |
| `/simulations` | Scenario list | mock | *planned* `GET /simulations` | `simulations` |
| `/simulations/[id]` | Levers, projected outcome | mock | *planned* `GET /simulations/:id`, `POST /simulations` | `simulations`, `scenario_levers`, `simulation_metrics`, `simulation_node_outcomes` |
| `/integrations` | Connected sources | mock | *planned* `GET /integrations` | `integrations`, `integration_processes`, `api_keys` |
| `/team` | Members and the permission matrix | mock | *planned* `GET /members` | `users`, `memberships` |
| `/audit` | Audit trail | mock | *planned* `GET /audit` | `audit_log` |
| `/settings` | Org settings, API keys, webhooks, notifications | mock | *planned* `GET /settings` | `organization_settings`, `user_preferences`, `api_keys`, `webhook_endpoints`, `notifications` |

The permission matrix rendered on `/team` is not decoration: it is the same
table the API enforces, defined once in
`backend/src/modules/auth/authorization.ts`.

## API endpoints

| Endpoint | Auth | Requires | Notes |
|---|---|---|---|
| `GET /health`, `/health/live`, `/health/ready` | **public** | — | A probe that needs a credential cannot report that the credential store is down. |
| `POST /auth/login` | **public** | — | Mints a session. Uniform answer for unknown address, wrong password and suspended account. |
| `POST /auth/refresh` | **public** | — | Rotates. Re-presenting a spent token revokes every session the account holds. |
| `POST /auth/logout` | session | user principal | Revokes server-side; the access token stops being honoured at once. |
| `GET /auth/me` | session | user principal | Profile, role, and the permissions the API will enforce. |
| `POST /events` | API key or session | scope `events:write` | Rate limited per tenant. |
| `POST /webhooks/:source/:integrationId` | **HMAC signature** | valid signature | `@Public()` only in the sense that a provider cannot hold our key; `WebhookGuard` still has to be satisfied. |
| `GET /signals` | API key or session | scope `signals:read` | |
| `GET /signals/:id` | API key or session | scope `signals:read` | A signal in another tenant is reported absent, never forbidden. |
| `POST /signals/:id/acknowledge` | API key or session | scope `signals:write` | |

Anything not listed as public is refused by the global `AuthenticationGuard`,
which is registered as an `APP_GUARD`. A controller added tomorrow is protected
without anyone deciding to protect it.

## Roles

Defined once, enforced in the guard, rendered on `/team`.

| Permission | viewer | analyst | operator | admin | owner |
|---|:--:|:--:|:--:|:--:|:--:|
| `processes.view` | ● | ● | ● | ● | ● |
| `signals.view` | ● | ● | ● | ● | ● |
| `recommendations.view` | ● | ● | ● | ● | ● |
| `simulations.run` | | ● | ● | ● | ● |
| `signals.acknowledge` | | | ● | ● | ● |
| `processes.edit` | | | ● | ● | ● |
| `recommendations.approve` | | | | ● | ● |
| `integrations.manage` | | | | ● | ● |
| `members.manage` | | | | ● | ● |
| `audit.view` | | | | ● | ● |
| `api-keys.manage` | | | | ● | ● |
| `billing.manage` | | | | | ● |

Each role is a superset of the one to its left, which is asserted in
`authorization.spec.ts` — a promotion never removes something and a demotion
never leaves something behind.

## Two kinds of credential

| | API key | Session |
|---|---|---|
| Holder | a machine (collector, integration) | a person |
| Presented as | `X-API-Key`, or `Authorization: Bearer iok_…` | `Authorization: Bearer <jwt>` |
| Lifetime | until revoked or expired | 15 minutes, refreshed for up to 30 days |
| Authorization from | scopes stored on the credential | role, re-read from `memberships` on every request |
| Stored as | SHA-256 of the key | nothing; only a keyed digest of the refresh token |
| Revocation | `revokedAt` on the key | `revokedAt` on the session, effective immediately |

Both resolve onto one `TenantContext`, and that context is the *only* source of
`organizationId` anywhere in the API. An organization id arriving in a body, a
query string or a header is attacker-controlled input and is never honoured.

## Where the console keeps its session

In two httpOnly cookies set by `/api/auth/login`: `insightos_session` (the
access token, path `/`) and `insightos_refresh` (path `/api/auth`, so it is not
attached to every request the console makes). No token is ever readable from
JavaScript, which is the difference between an XSS bug that defaces a page and
one that walks off with a session.

## Data model

`backend/docs/database.md` covers the tables — what each one holds, why it is
shaped that way, and which are written by running code today.
