# InsideMap

Preventive Process Intelligence Platform

> Don't wait for the problem. Understand the risk before it becomes one.

InsideMap observes operational events from connected systems, builds a map of an
organisation's processes, detects emerging risk, explains what it has found,
simulates changes before they are applied, and recommends actions with the
evidence behind them.

This repository contains the Next.js console and the NestJS API. The console
reaches the API through its server-side proxy, and the backend supports both real
Postgres/Redis adapters and a complete in-memory mode for local work.

**Every console surface reads from the API.** There is no mock dataset and no
demo fallback; `src/mocks` was deleted once the last screen was migrated. A
screen that cannot reach the API says so rather than quietly rendering invented
numbers.

---

## Getting started

Install dependencies in both workspaces:

```bash
npm install
cd backend
npm install
```

For a local run without Docker, start the API in one terminal:

```bash
cd backend
PERSISTENCE_DRIVER=memory STREAM_DRIVER=memory npm run dev
```

Start the console in another terminal:

```bash
npm run dev
```

Then open <http://localhost:3000>. The API listens on
<http://localhost:4000/api/v1> by default. Create an account at `/signup` and
sign in; no database seed is required in memory mode. On Windows PowerShell:

```powershell
$env:PERSISTENCE_DRIVER = "memory"
$env:STREAM_DRIVER = "memory"
npm run dev
```

Memory mode holds everything — accounts, events, the queue — in the API
process, so run the API alone and expect the data to disappear with it. The
event worker is a separate process (`npm run dev:worker`) with its own memory,
which means it can only see the queue when both processes share real
infrastructure.

For the real stack, copy `backend/.env.example` to `backend/.env`, start
Postgres and Redis with `docker compose -f backend/docker-compose.yml up -d`,
then:

Behind a transaction pooler — Supabase's port 6543, or any PgBouncer — the
`DATABASE_URL` **must** carry `?pgbouncer=true&connection_limit=1`, and
`DIRECT_URL` must point at the session port for migrations. Without the flag
every query fails with `42P05: prepared statement "s1" already exists`, which is
a total outage rather than a degradation. `backend/.env.example` explains both.

| Script | Purpose |
| --- | --- |
| `npm run dev` | Development server |
| `npm run build` | Production build |
| `npm run start` | Serve the production build |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run lint` | Next.js lint |
| `npm test` | Console unit tests (Vitest) |

Backend commands are run from `backend/`:

| Script | Purpose |
| --- | --- |
| `npm run dev` | API in watch mode |
| `npm run dev:worker` | Worker in watch mode |
| `npm run build` | Compile the API |
| `npm run typecheck` | TypeScript validation |
| `npm run lint` | ESLint over `src` and `test` |
| `npm test` | Backend unit and end-to-end tests |
| `npm run prisma:migrate` | Apply database migrations |
| `npm run db:seed` | Create a development owner account |
| `npm run db:seed:demo` | Generate demo events through the real pipeline |

---

## The idea the product is built around

An operations tool earns trust by being precise about *what kind of claim* it is
making. InsideMap keeps three categories visually and structurally distinct, and
that distinction drives most of the design decisions in this codebase:

| Kind | Meaning | How it is rendered |
| --- | --- | --- |
| **Observed** | Something happened and was recorded | Neutral foreground, solid lines, verbatim measurements |
| **Detected** | A detector flagged a deviation from observed data | Status colour (ok / warn / critical / unknown) |
| **Projected** | A model expects something to happen | Violet `--forecast`, dashed lines, always with a ± band |

Two consequences worth calling out:

- **A signal never states a cause.** It presents an evidence ledger of things
  that were measured, then a ranked list of *hypotheses* with likelihoods — and,
  for each, the specific check that would confirm or kill it. The platform only
  has correlational evidence, so the UI never pretends otherwise.
- **`unknown` is not `zero`.** A process whose collector has stopped reporting
  renders as unmeasurable — a dashed ring and an em dash — never as a healthy
  green zero.

---

## The core flow

The application is built around one journey, and every surface is a step in it:

```text
Dashboard → detect risk → open signal → read evidence → open process
   → inspect timeline → run simulation → review recommendation
   → approve or reject → measure result
```

### Public surfaces

| Route | Purpose |
| --- | --- |
| `/` | Public landing page |
| `/login`, `/signup` | Sign in and registration |
| `/verify-email`, `/forgot-password`, `/reset-password` | Account recovery, reachable without a session |
| `/onboarding/organization` | First-run organisation setup |
| `/dashboard` | Operational state, KPIs, emerging risks |
| `/processes` | Every discovered process, ranked by health |
| `/process-map` | React Flow topology with a step inspector |
| `/processes/[id]` | Per-process detail across six tabs |
| `/events` | Virtualised event stream with correlation tracing |
| `/signals` | Detection console with an evidence-first detail view |
| `/recommendations` | Proposals, each with evidence, projection and risks |
| `/recommendations/[id]` | Full investigation and the decision record |
| `/simulations` | Three-pane scenario simulator with live prediction |
| `/simulations/[id]` | A saved run with its levers and assumptions |
| `/integrations` | Connected systems and ingestion health |
| `/team`, `/audit`, `/settings` | Administration, RBAC matrix, audit log |

`⌘K` / `Ctrl+K` opens federated search across six domains. It queries the
server, not the query cache: typing "checkout" finds a process whether or not
the processes page has been opened in this session, and a domain whose request
fails is omitted from the results rather than failing the whole palette.

---

## Architecture

```text
src/
├── app/                      # App Router. Pages are thin; they compose features.
│   ├── (app)/                # Authenticated shell (sidebar + topbar)
│   ├── api/auth/*            # Route handlers that mint and clear session cookies
│   ├── api/proxy/[...path]/  # The console's only route to the API
│   └── globals.css           # Design tokens — the single source of colour truth
├── components/
│   ├── ui/                   # shadcn-style primitives on Radix
│   ├── common/               # Cross-domain: status, metrics, states, filters
│   ├── charts/               # Recharts wrappers + hand-rolled sparkline
│   ├── landing/              # Public marketing surface
│   └── layout/               # Shell, sidebar, topbar, command palette
├── features/                 # Domain UI, one folder per domain
├── hooks/                    # TanStack Query wrappers + app state
├── lib/
│   ├── api/                  # The only place that talks to a backend
│   ├── auth/                 # Cookie names, session helpers, permission checks
│   ├── format.ts             # All number/date formatting
│   └── constants.ts          # Status vocabulary, thresholds, time ranges
└── types/                    # Domain models
```

### Access

Every route that is not explicitly public is protected. `src/middleware.ts`
redirects an unauthenticated visitor to `/login`, and both
`src/app/(app)/layout.tsx` and `src/app/onboarding/layout.tsx` re-check on the
server; the matcher is written as an exclusion of static assets rather than a
list of protected pages, so a route added later is covered without anyone
remembering to cover it. The public set is small and enumerated in one place:
`/`, `/login`, `/signup`, `/verify-email` and the `/api/auth/*` handlers.

The public set is deliberately small and each entry has a reason: the landing
page, sign-in and sign-up, and the four flows whose whole point is that the
person cannot sign in yet — `/verify-email`, `/login/callback`,
`/forgot-password` and `/reset-password`.

Neither check is the security boundary — both decide what to render, and the API
refuses the request either way. Session tokens live in httpOnly cookies set by
the `/api/auth/*` route handlers, so no token is ever readable from JavaScript.

`docs/app-map.md` maps every screen to the endpoint that serves it, the tables
behind it and the permission it needs.

### The API boundary

Components never call `fetch`. They use hooks in `hooks/use-insight-queries.ts`,
which call modules in `lib/api/*.api.ts`, which use `http()` in
`lib/api/client.ts`. `http()` sends requests through `/api/proxy`; the proxy
attaches the session from an httpOnly cookie and forwards to
`INSIGHTOS_API_URL`, defaulting to `http://localhost:4000/api/v1`.

```text
component → hook (query keys, cache) → *.api.ts → client.ts → proxy → API
```

The one exception is `lib/api/auth.api.ts`, which calls `/api/auth/*` directly.
Those handlers exist to *set* the cookies the proxy only reads, so they cannot
go through it.

Cache keys live in one place (`lib/api/query-keys.ts`) so invalidation can target
a whole domain or a single entity without any component knowing the layout.

The proxy carries an explicit allowlist rather than tunnelling everything: its
only authorization is "holds a session cookie", which is too weak a gate for
every endpoint the API has. Adding a console surface means adding a line to that
list.

### Optimistic updates, deliberately asymmetric

Acknowledging a signal updates the cache immediately — it is reversible and low
stakes. Approving a recommendation does **not**: it is a consequential, audited
decision, and showing it as done before the server agrees would be a lie in
exactly the place where the product's credibility is decided.

### The simulation model

The projection model lives in the API, in
`backend/src/domain/simulation/queueing.ts`, and the console renders what it
returns. `POST /simulations/preview` projects without saving, which is what makes
the simulator respond as levers move; `POST /simulations` persists a run.

It is an M/M/1 queue — one server, Poisson arrivals, exponential service times —
chosen because it is *legible* rather than because it is the most accurate model
available. Every number traces back to two observed quantities and one formula a
reader can check. What it says in one line: as utilisation approaches 1, waiting
time goes to infinity, and that non-linearity is the entire reason to simulate
rather than extrapolate.

The UI says it is a model everywhere it renders the output — uncertainty bands on
every projected value, an explicit assumption list beside every result, and
hedged verdict wording. A verdict is only "unfavourable" when a step actually
saturates or SLA risk becomes material; latency moving on its own is a trade-off
to weigh, not a failure.

### Determinism

All formatting is pinned to `en-GB` / `UTC`. Server and client must render
byte-identical output or every timestamp becomes a hydration mismatch, and a
locale read from the browser is exactly the kind of value the server cannot know.

---

## Design system

**"Graphite & Beacon"** — a cool graphite substrate with a single teal accent.
Colour is spent almost exclusively on meaning; everything else is hairlines,
spacing and type weight.

- Tokens are defined once in `globals.css` and consumed through Tailwind v4's
  `@theme inline`. Status colour is centralised in `lib/constants.ts` so
  "warning" is the same amber in a badge, a graph node, a chart series and a
  table cell.
- Panels are flat: a hairline border and a surface fill, no shadow. Elevation is
  reserved for things that genuinely float — popovers and drawers.
- Numbers use tabular figures everywhere so they never jitter on update.
- Deltas are coloured by whether the movement is *good*, not by whether it is
  up. Latency rising is red; throughput rising is green.
- Both light and dark themes are complete; dark is the default. The landing page
  opts out of the toggle entirely — it is art-directed, not a workspace the
  reader configures.

### Interface states

Every surface implements the full set: loading, skeleton, empty, error,
permission denied, offline, and partial data. These are deliberately distinct —
an empty result, a failed request and a permission wall are different problems
with different next actions, and collapsing them into one grey box is how
operations tools lose their users' trust.

`PartialDataNotice` exists because under-reporting silently is worse than
showing a smaller number with a caveat; the events endpoint carries its own
coverage metadata.

### Accessibility & performance

Semantic HTML, full keyboard navigation, visible focus rings, ARIA on every
custom control, a skip link, and `prefers-reduced-motion` honoured globally.

Server Components by default with client boundaries only where interaction
requires them; virtualised event rows via `@tanstack/react-virtual`; paginated
lists (the API offers no unbounded fetch for events); `optimizePackageImports`
for the three heavy libraries; and a hand-rolled SVG sparkline instead of pulling a
chart runtime into five KPI tiles.

---

## A note on the name

The product was renamed from InsightOS to InsideMap. The rename covers prose and
user-visible surfaces; it deliberately stops at identifiers that are part of a
wire contract, because renaming those breaks live deployments for no benefit.
Still spelled the old way, on purpose:

| Identifier | Where |
| --- | --- |
| `insightos_session`, `insightos_refresh` | Session cookie names |
| `iok_<prefix>_<secret>` | API key format |
| `x-insightos-signature` | First-party webhook signature header |
| `insightos:events` | Redis stream key |
| `INSIGHTOS_API_URL` | Console environment variable |

---

## Stack

Next.js 15 (App Router) · React 19 · TypeScript · Tailwind CSS v4 ·
shadcn/ui-style primitives on Radix · Lucide · Recharts · React Flow
(`@xyflow/react`) · TanStack Query · TanStack Virtual · React Hook Form · Zod ·
`next-themes` · Sonner · Vitest

`components.json` follows the standard shadcn registry convention, so components
from external registries can be added with
`npx shadcn@latest add "<url>"` and will pick up these tokens automatically.

---

## Documentation

- [`docs/app-map.md`](docs/app-map.md) — every screen, the endpoint behind it,
  the tables it reads and the permission it needs
- [`backend/README.md`](backend/README.md) — the API: what is built, what is
  not, and the decisions behind both
- [`backend/docs/`](backend/docs) — architecture, detection and scoring,
  security, the API surface, the database, and five ADRs
- [`backend/docs/ai-local.md`](backend/docs/ai-local.md) — **IA Local (pt-PT)**:
  Fase 1 (PoC) do plano de IA auto-hospedada, com assistente conversacional
  sobre dados do InsideMap via Ollama/vLLM
- [`backend/docs/ai-rag.md`](backend/docs/ai-rag.md) — **RAG Local (pt-PT)**:
  Fase 2 do plano, com pesquisa documental privada (pgvector + BGE-M3) e
  citação automática de fontes pelo assistente
- [`backend/docs/ai-ml.md`](backend/docs/ai-ml.md) — **Camada preditiva (pt-PT)**:
  Fase 3 do plano, com micro-serviço Python (FastAPI + LightGBM +
  statsmodels + scikit-learn) para risco de SLA, deteção de anomalias,
  forecasting e conformance checking, consumido pelo assistente da Fase 1
- [`backend/docs/ai-mcp.md`](backend/docs/ai-mcp.md) — **Fase 4 (pt-PT)**:
  servidor MCP com as mesmas tools de leitura do assistente
- [`backend/docs/ai-governance.md`](backend/docs/ai-governance.md) —
  **Fase 5 (pt-PT)**: PII, auditoria, Langfuse self-hosted, eval em CI,
  rate limit / OWASP, scheduler, AI Act
- [`backend/docs/ai-act.md`](backend/docs/ai-act.md) — esqueleto de DPIA e
  transparência (art.º 50.º), informativo
