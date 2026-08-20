# InsideMap

Preventive Process Intelligence Platform

> Don't wait for the problem. Understand the risk before it becomes one.

InsideMap observes operational events from connected systems, builds a map of an
organisation's processes, detects emerging risk, explains what it has found,
simulates changes before they are applied, and recommends actions with the
evidence behind them.

This repository contains the Next.js console and the NestJS API. The console
reaches the API through its server-side proxy, while the backend supports both
real Postgres/Redis adapters and a complete in-memory mode for local work.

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

For the real stack, copy `backend/.env.example` to `backend/.env`, start
Postgres and Redis with `docker compose -f backend/docker-compose.yml up -d`,
then run `cd backend; npm run prisma:migrate; npm run db:seed`.

| Script | Purpose |
| --- | --- |
| `npm run dev` | Development server |
| `npm run build` | Production build |
| `npm run start` | Serve the production build |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run lint` | Next.js lint |

Backend commands are run from `backend/`:

| Script | Purpose |
| --- | --- |
| `npm run dev` | API in watch mode |
| `npm run build` | Compile the API |
| `npm run typecheck` | TypeScript validation |
| `npm test` | Backend unit and end-to-end tests |
| `npm run prisma:migrate` | Apply database migrations |
| `npm run db:seed` | Create a development owner account |

---

## The idea the product is built around

An operations tool earns trust by being precise about *what kind of claim* it is
making. InsightOS keeps three categories visually and structurally distinct, and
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
  green zero. Identity Verification in the demo dataset exists to exercise this
  path.

---

## The core flow

The application is built around one journey, and every surface is a step in it:

```text
Dashboard → detect risk → open signal → read evidence → open process
   → inspect timeline → run simulation → review recommendation
   → approve or reject → measure result
```

| Route | Purpose |
| --- | --- |
| `/dashboard` | Operational state, emerging risks, priority actions |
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

`⌘K` / `Ctrl+K` opens federated search across every entity type.

---

## Architecture

```text
src/
├── app/                      # App Router. Pages are thin; they compose features.
│   ├── (app)/                # Authenticated shell (sidebar + topbar)
│   └── globals.css           # Design tokens — the single source of colour truth
├── components/
│   ├── ui/                   # shadcn-style primitives on Radix
│   ├── common/               # Cross-domain: status, metrics, states, filters
│   ├── charts/               # Recharts wrappers + hand-rolled sparkline
│   └── layout/               # Shell, sidebar, topbar, command palette
├── features/                 # Domain UI, one folder per domain
├── hooks/                    # TanStack Query wrappers + app state
├── lib/
│   ├── api/                  # The only place that talks to a backend
│   ├── format.ts             # All number/date formatting
│   └── constants.ts          # Status vocabulary, thresholds, time ranges
├── mocks/                    # Deterministic seeded dataset
└── types/                    # Domain models
```

### Access

Every console route is protected. `src/middleware.ts` redirects an
unauthenticated visitor to `/login`, and `src/app/(app)/layout.tsx` re-checks on
the server; the matcher is written as an exclusion of static assets rather than
a list of protected pages, so a route added later is covered without anyone
remembering to cover it.

Neither check is the security boundary — both decide what to render, and the API
refuses the request either way. Session tokens live in httpOnly cookies set by
the `/api/auth/*` route handlers, so no token is ever readable from JavaScript.

`docs/app-map.md` maps every screen to the endpoint that serves it, the tables
behind it and the permission it needs.

### The API boundary

Components never call `fetch`. They use hooks in `hooks/use-insight-queries.ts`,
which call modules in `lib/api/*.api.ts`, which use `http()` in
`lib/api/client.ts` for connected API features. `http()` sends requests through
`/api/proxy`; the proxy attaches the session from an httpOnly cookie and forwards
to `INSIGHTOS_API_URL`, defaulting to `http://localhost:4000/api/v1`.

The older `request()` helper and deterministic mocks remain available for
features that have not yet been migrated to backend endpoints. This keeps an
unfinished screen distinguishable from an API outage instead of silently
falling back to demo data.

```text
component → hook (query keys, cache) → *.api.ts → client.ts → proxy → API
```

Cache keys live in one place (`lib/api/query-keys.ts`) so invalidation can target
a whole domain or a single entity without any component knowing the layout.

### Optimistic updates, deliberately asymmetric

Acknowledging a signal updates the cache immediately — it is reversible and low
stakes. Approving a recommendation does **not**: it is a consequential, audited
decision, and showing it as done before the server agrees would be a lie in
exactly the place where the product's credibility is decided.

### Deterministic mock data

Every mock value derives from a seeded PRNG (`mocks/random.ts`) and a fixed
reference clock (`REFERENCE_NOW`), never `Math.random()` or `Date.now()`. Two
reasons: server and client must render byte-identical output or every timestamp
becomes a hydration mismatch, and a dataset that reshuffles on each render is
impossible to review.

All formatting is pinned to `en-GB` / `UTC` for the same reason.

The dataset contains 10 processes, 138 events, 20 signals, 15 recommendations,
5 simulations, 8 integrations, 15 members and 22 audit entries. Event traces are
ordered so a correlation group reads as a real run — created before shipped
before completed.

### The simulation model

`lib/api/simulations.api.ts` implements a deliberately transparent model rather
than a black box: latency responds to utilisation through a bounded M/M/1-style
queueing term, capacity divides offered load, and structural levers apply
multipliers derived from each step's measured contribution.

It is a model, and the UI says so everywhere it renders the output — uncertainty
bands on every projected value, an explicit assumption list beside every result,
and hedged verdict wording. A verdict is only "unfavourable" when a step
actually saturates or SLA risk becomes material; latency moving on its own is a
trade-off to weigh, not a failure.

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
- Both light and dark themes are complete; dark is the default.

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
for the three heavy libraries; and a hand-rolled SVG sparkline instead of
pulling a chart runtime into five KPI tiles.

---

## Stack

Next.js 15 (App Router) · React 19 · TypeScript · Tailwind CSS v4 ·
shadcn/ui-style primitives on Radix · Lucide · Recharts · React Flow
(`@xyflow/react`) · TanStack Query · TanStack Virtual · React Hook Form · Zod ·
`next-themes` · Sonner

`components.json` follows the standard shadcn registry convention, so components
from external registries can be added with
`npx shadcn@latest add "<url>"` and will pick up these tokens automatically.
