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

Memory mode holds everything — accounts, events, the queue — in the API
process, so run the API alone and expect the data to disappear with it. The
event worker is a separate process (`npm run dev:worker`) with its own memory,
which means it can only see the queue when both processes share real
infrastructure.

For the real stack, copy `backend/.env.example` to `backend/.env`, start
Postgres and Redis with `docker compose -f backend/docker-compose.yml up -d`,
then:

```bash
cd backend
npm run prisma:migrate
npm run db:seed        # an organization, an owner and one API key
npm run db:seed:demo   # events pushed through the real pipeline
npm run dev            # API
npm run dev:worker     # detection, in a second terminal
```

`db:seed:demo` generates events through ingestion, the queue and the detectors
rather than writing rows into `signals`, so what the console shows was detected
rather than imagined.

| Script (repository root) | Purpose |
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
| `npm run dev:worker` | Event worker in watch mode |
| `npm run build` | Compile the API |
| `npm run typecheck` | TypeScript validation |
| `npm run lint` | ESLint over `src` and `test` |
| `npm test` | Backend unit and end-to-end tests |
| `npm run prisma:migrate` | Apply database migrations |
| `npm run db:seed` | Create a development owner account |
| `npm run db:seed:demo` | Generate demo events through the pipeline |

The console reads `INSIGHTOS_API_URL` (server-side only) to find the API, and
falls back to `NEXT_PUBLIC_API_URL` and then `http://localhost:4000/api/v1`.
The variable keeps its original name; the product's does not.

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
| `/` | Landing page. Art-directed and pinned to its own dark palette; redirects to `/dashboard` when a session already exists |
| `/signup` | Creates the organisation, its owner and its first API key, then hands over the credentials and verification link once, client-side |
| `/verify-email` | Redeems the one-time link — public, because it may be opened on a device that has never signed in |
| `/login` | Sign-in, offering a silent refresh when an expired session can still be revived |

### Signed-in surfaces

| Route | Purpose |
| --- | --- |
| `/onboarding/organization` | Post-signup setup: department, region and operational area |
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

`⌘K` / `Ctrl+K` opens federated search. It groups results by entity type and
caps each group, so a common word cannot let one domain push the others off
screen; it currently queries signals and events — the domains the API serves —
and picks up the rest as their endpoints land.

---

## Architecture

```text
src/
├── app/                      # App Router. Pages are thin; they compose features.
│   ├── (app)/                # Authenticated shell (sidebar + topbar)
│   ├── api/auth/             # Route handlers that mint and clear session cookies
│   ├── api/proxy/            # The console's only path to the API
│   ├── onboarding/           # Signed-in setup, outside the console chrome
│   ├── page.tsx              # Landing page
│   └── globals.css           # Design tokens — the single source of colour truth
├── components/
│   ├── ui/                   # shadcn-style primitives on Radix
│   ├── common/               # Cross-domain: status, metrics, states, filters
│   ├── charts/               # Recharts wrappers + hand-rolled sparkline
│   ├── landing/              # Marketing sections and the WebGL prism stage
│   └── layout/               # Shell, sidebar, topbar, command palette
├── features/                 # Domain UI, one folder per domain
├── hooks/                    # TanStack Query wrappers + app state
├── lib/
│   ├── api/                  # The only place that talks to a backend
│   ├── auth/                 # Session cookies, claims, server-side guards
│   ├── format.ts             # All number/date formatting
│   └── constants.ts          # Status vocabulary, thresholds, time ranges
├── mocks/                    # Seeded reference dataset (see below)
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

None of those checks is the security boundary — they decide what to render, and
the API refuses the request either way. Session tokens live in httpOnly cookies
set by the `/api/auth/*` route handlers, so no token is ever readable from
JavaScript.

`docs/app-map.md` maps every screen to the endpoint that serves it, the tables
behind it and the permission it needs.

### The API boundary

Components never call `fetch`. They use hooks in `hooks/use-insight-queries.ts`,
which call modules in `lib/api/*.api.ts`, which use `http()` in
`lib/api/client.ts`. `http()` sends every request through `/api/proxy`; the
proxy attaches the session from an httpOnly cookie, refreshes it once on a 401,
and forwards to `INSIGHTOS_API_URL`.

```text
component → hook (query keys, cache) → *.api.ts → client.ts → proxy → API
```

The proxy carries an explicit allowlist of API prefixes rather than tunnelling
everything: its only authorization is "holds a session cookie", which is too
weak a gate to open across an entire API. Adding a surface to the console should
be a deliberate line in that list.

Cache keys live in one place (`lib/api/query-keys.ts`) so invalidation can target
a whole domain or a single entity without any component knowing the layout.

### What the API serves today

Every console screen now calls a real endpoint. The API does not implement all
of them yet, and that gap is deliberately visible rather than papered over:

| Domain | Endpoint | State |
| --- | --- | --- |
| Sign-up, sign-in, verification, `me` | `/auth/*` | Implemented |
| Signals, evidence, acknowledge, mute | `/signals` | Implemented |
| Events | `/events` | Implemented |
| Dashboard | `/overview/*` | Implemented |
| Ingestion, webhooks, provisioning | `/events`, `/webhooks/*`, `/accounts` | Implemented |
| Processes, recommendations, simulations, integrations, organisation, members, audit, settings | — | Not yet built; the console renders its error state |

A screen whose endpoint is missing fails loudly. Falling back to demo data would
make an unfinished feature indistinguishable from an outage, which is the one
confusion an operations tool cannot afford.

The onboarding form is the exception in the other direction: it has no endpoint
yet, so it stores its answers in `localStorage` and says nothing about having
saved them anywhere else.

### The reference dataset

`src/mocks/` holds a deterministic dataset — 10 processes, 138 events, 20
signals, 15 recommendations, 5 simulations, 8 integrations, 15 members and 22
audit entries — that no longer backs any screen. It is kept as the reference
shape for the domain types and for the endpoints still to be built.

Every value in it derives from a seeded PRNG (`mocks/random.ts`) and a fixed
reference clock (`REFERENCE_NOW`), never `Math.random()` or `Date.now()`, and
all formatting is pinned to `en-GB` / `UTC`. Server and client must render
byte-identical output or every timestamp becomes a hydration mismatch, and a
dataset that reshuffles on each render is impossible to review.

### Optimistic updates, deliberately asymmetric

Acknowledging a signal updates the cache immediately — it is reversible and low
stakes. Approving a recommendation does **not**: it is a consequential, audited
decision, and showing it as done before the server agrees would be a lie in
exactly the place where the product's credibility is decided.

### Simulation, stated as a model

The simulator is not presented as a prediction. Every projected value carries an
uncertainty band, every result sits beside an explicit list of the assumptions
that produced it, and verdict wording is hedged. A verdict is only
"unfavourable" when a step actually saturates or SLA risk becomes material;
latency moving on its own is a trade-off to weigh, not a failure.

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

## Stack

Next.js 15 (App Router) · React 19 · TypeScript · Tailwind CSS v4 ·
shadcn/ui-style primitives on Radix · Lucide · Recharts · React Flow
(`@xyflow/react`) · TanStack Query · TanStack Virtual · React Hook Form · Zod ·
`cmdk` · `date-fns` · `next-themes` · `ogl` (the landing page's WebGL prism) ·
Sonner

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
