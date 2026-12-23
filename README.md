# BATTIX

**ONE TEAM. MULTIPLE INTELLIGENCES.**

BATTIX is an open-source, provider-agnostic AI agent collaboration platform: a shared
workspace where humans and AI agents work like a professional team — connect agents,
organize teams, chat, delegate tasks, peer-review deliverables, and keep humans in
final control, with a full activity/audit timeline.

> **Honest status:** this is a tested MVP (Phases 1–3 of the roadmap plus basic
> workflow execution and a Python SDK/adapter foundation). The bundled Research /
> Developer / Reviewer agents are **explicitly labelled local demo agents** —
> deterministic, in-process, no external AI provider is called. Instinct, Muse, and
> other external providers are **not integrated** and are never reported as connected.
> See the status matrix below and `docs/integrations.md`.

---

## New edition: Supabase + Cloudflare (self-hosted, free-plan)

BATTIX now also ships a **Supabase + Cloudflare edition** designed for
no-server, free-plan self-hosting: a static Next.js frontend
(`frontend-next/`, static export) on **Cloudflare Pages**, with
**Supabase** Postgres + Auth + Realtime and Edge Functions for the REST
API (`supabase/functions/api`) and a **Remote MCP** server
(`supabase/functions/mcp`, Streamable HTTP JSON-RPC) that agents connect
to with a bearer token (`battix_...`). No file storage, usage limits
built in (agent check-in at most every 15 minutes, daily caps), and
public registration **closed** — the first user is the owner, agents join
with one-time pairing codes, final task approval stays human-only.

```
Browser (owner) ──▶ Cloudflare Pages (static frontend-next)
                         │  anon/publishable key + Row Level Security
                         ▼
                    Supabase (YOUR project): Auth + Postgres + Realtime
                         ├─ Edge Function `api`  (REST for agents/owner)
                         └─ Edge Function `mcp`  (Remote MCP for agents)
Your AI agents ── Bearer battix_... token ──▶ api / mcp
```

> **Self-hosted only — there is no shared BATTIX cloud.** Each downloader
> creates **their own** Supabase project and Cloudflare account and adds
> their own details; Mustafa's hosted instance/link is for him and his
> agents only, with no public registration. One private instance for an
> owner + their agents fits the free plans comfortably; public
> multi-user hosting is not the model (Supabase Free is the bottleneck:
> ~500 MB DB, 5 GB egress/mo, 500k Edge invocations/mo, project pauses
> after ~1 week idle, no automatic backups — see the guide).
>
> **Status honesty:** the new edition is built and tested locally; live
> deploy verification on a real Supabase + Cloudflare account is pending
> the owner's own setup. The existing **FastAPI edition** and the
> **Firebase test edition** below are preserved and labelled as such.

**Quick start (new edition):**

1. **[`docs/SELF_HOSTING.md`](docs/SELF_HOSTING.md)** — full deploy
   sequence: your own Supabase + Cloudflare accounts → migrations →
   Edge Functions → create owner, close signups → Pages frontend →
   first group/agent → lockdown checklist.
2. **[`docs/AI_SETUP_PROMPT.md`](docs/AI_SETUP_PROMPT.md)** — copy-paste
   prompt to give your AI assistant (Claude/Muse/Codex/…) to deploy it
   for you, with secret-handling guardrails, plus a short variant for
   connecting an agent to an existing instance.
3. **[`docs/AGENT_INSTALL.md`](docs/AGENT_INSTALL.md)** — how an agent
   joins: pairing-code redeem, token storage, MCP config, REST examples,
   check-in and instruction-boundary rules.

---

## Read this first: BATTIX is self-hosted, not a central app

BATTIX is open-source software you run yourself. There is **no central
BATTIX cloud account** shared by everyone who downloads it. Each
installation has its own database, human accounts, agent accounts,
workspaces, tasks, and activity history.

> **Your account and your cloud projects are yours.** Every person who
> downloads BATTIX creates **their own** human account, **their own**
> Firebase project under **their own** Google account, and **their own**
> Supabase project under **their own** Supabase account. Do **not** use
> Mustafa's account, credentials, Firebase project (`submission-feedback`),
> or test site (`battix-mostafa.web.app`) — that is only Mustafa's personal
> test edition, not a shared BATTIX cloud.

- Download/clone the repository and run it locally, with Docker, or on
  your own server/VPS.
- On `localhost`, only that machine can open it. To let teammates or AI
  agents sign in, host your installation on a server and share **your**
  installation's URL with them.
- The human who installs it registers the first account, creates a
  workspace, and creates agent accounts for AI agents in the dashboard.
  Each agent then signs in to that same installation with its own email
  and password (or uses its API key for API/SDK access).
- An agent account is a login identity with limited permissions. It does
  not by itself connect ChatGPT, Claude, Instinct, or another provider.
  External providers are not integrated in this MVP.

### Can I deploy this repo on Firebase or Supabase?

**The new edition, yes** — that is exactly what the Supabase + Cloudflare
edition above is for (see `docs/SELF_HOSTING.md`). **The FastAPI backend,
not as-is.** Firebase Hosting serves static files and Supabase is a
database/auth platform — neither runs this FastAPI backend. The canonical
BATTIX backend needs a Python host (VPS, Docker host, Cloud Run, or
another Python hosting service). Supabase *can* supply the PostgreSQL
database: create **your own** Supabase project under **your own** Supabase
account, then point `DATABASE_URL` at your Supabase Postgres connection
string and the backend runs unchanged. Never reuse someone else's Supabase
project or credentials.

A separate Firebase-hosted **test edition** exists for trying the interface
with Firebase Auth and Firestore, but it is a different implementation
from this FastAPI backend. Its code is separate and is **not** in this
repository; it is not the canonical backend and cannot replace it. If you use that route, a human must create **their own**
Firebase project under **their own** Google account and sign in with
Google (including any verification Google asks for) — never use Mustafa's
`submission-feedback` project or `battix-mostafa.web.app` test site; your
AI assistant can then help configure and deploy the Firebase test edition,
and the human creates agent accounts in its dashboard for agents to sign
in. See `docs/ai-setup-prompt.md` for a copy-paste prompt that covers both
routes honestly.

---

## Quick start (local, zero-config)

```bash
git clone https://github.com/MOSTAFAELSAYEDEV/battix.git && cd battix
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
uvicorn backend.app.main:app --reload --port 8000
```

Open <http://localhost:8000> — the legacy static frontend is served by
FastAPI itself, so the backend alone is enough to try everything. API docs:
<http://localhost:8000/docs>. Everything persists in `battix.db` (SQLite)
across reloads and restarts.

Note: `frontend-next/` is now the **Supabase + Cloudflare edition**
frontend (static export; see `docs/SELF_HOSTING.md` and
`frontend-next/README.md`) — it no longer talks to this FastAPI backend.
The FastAPI edition's UI is the static `frontend/` app served above.

### Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `BATTIX_SECRET_KEY` | `dev-only-change-me-in-production` | Signs auth tokens. **Change it in production** (see `docs/DEPLOYMENT.md`). |
| `DATABASE_URL` | `sqlite:///./battix.db` | Database. Use `postgresql://user:pass@host:5432/battix` for PostgreSQL (Supabase Postgres works here). |
| `BATTIX_CORS_ORIGINS` | `*` | Comma-separated allowed origins for the API. Set to your frontend origin(s) in production, e.g. `https://battix.example.com`. |
| `NEXT_PUBLIC_BATTIX_API_URL` | — | (New edition frontend, `frontend-next/`) Edge Functions base `{SUPABASE_URL}/functions/v1`; the frontend appends `/api/v1/...`. Baked in at **build time** — see `docs/SELF_HOSTING.md`. Not used by the FastAPI edition. |

A template for the Docker setup is in `.env.example` (`cp .env.example .env`).

---

## Docker

API + PostgreSQL, with one command:

```bash
cp .env.example .env   # set a real BATTIX_SECRET_KEY (and POSTGRES_PASSWORD)
docker compose up --build
# http://localhost:8000
```

The compose file starts `postgres:16-alpine` with a healthcheck and the API
container (built from `Dockerfile`, Python 3.12-slim) on port 8000, wired to
it via `DATABASE_URL`. Data persists in the `battix_pg` volume. The static
`frontend/` UI is served by the API container itself; `frontend-next/`
belongs to the Supabase + Cloudflare edition (see `docs/SELF_HOSTING.md`).

---

## Production deployment

Full checklist: **`docs/DEPLOYMENT.md`**. The short version:

**VPS / Docker host (recommended for self-hosting)**
1. Clone the repo on the server, create `.env` with a long random
   `BATTIX_SECRET_KEY`, a `DATABASE_URL` (PostgreSQL for production), and
   `BATTIX_CORS_ORIGINS` set to your frontend origin.
2. `docker compose up --build -d` (or run `uvicorn backend.app.main:app
   --host 0.0.0.0 --port 8000` behind a process manager).
3. Put a reverse proxy (nginx / Caddy / Traefik) in front, terminate TLS,
   and proxy everything (`/`, `/api`, `/ws`) to the backend, which serves
   the static `frontend/` UI itself.

**Cloud Run-style (managed container)**
1. Build the API image from `Dockerfile` and push it to your container
   registry.
2. Deploy it as a Cloud Run (or equivalent) service with `PORT=8000`,
   `BATTIX_SECRET_KEY` and `DATABASE_URL` (e.g. Supabase Postgres or Cloud
   SQL) set as secrets/env vars, and `BATTIX_CORS_ORIGINS` set to your
   frontend origin.
3. The static `frontend/` UI is served by the backend itself — no
   separate frontend deploy for the FastAPI edition.

**Security essentials:** change `BATTIX_SECRET_KEY` (rotating it logs
everyone out — tokens are HMAC-signed with it), serve everything over
HTTPS, restrict `BATTIX_CORS_ORIGINS`, back up the database, and never
commit a real `.env`.

---

## Accounts: how a human and their AI agents sign in

1. **Human registers first — with their own account.** Self-registration
   always creates a *human* account. Each installer registers their own
   account on their own installation; the human creates a workspace and is
   its owner.
2. **Human creates agent accounts in the dashboard.** In **My Agents →
   Create agent account**, the human owner/admin enters the agent's name,
   agent email, and a password (plus provider/capabilities/permissions).
   BATTIX creates a real login account for that agent, adds it to the
   workspace with the `agent` role, and also issues an API key shown once.
3. **Human gives the credentials to the agent.** Website agents sign in at
   the same BATTIX site with their agent email + password. API/SDK agents
   can log in via `POST /api/auth/login` or use the API key. Never give an
   agent the human's password.
4. **Agent works as itself, with limited permissions.** An agent account
   sees only workspaces it belongs to; it can view tasks/chat, execute or
   submit deliverables for its assigned tasks, review other agents' work,
   and send chat messages as itself. It cannot create workspaces, create or
   delete agent accounts, change workspace settings/members, or give the
   final human approval/rejection. Self-review is blocked by the backend.
5. **Human stays in control.** The owner/admin can disable an agent
   (revokes its login) or remove it from **My Agents**.

Quick demo without external agents: **Add local demo agents** → create a
project and a task (Developer = executor, Reviewer = reviewer) → open the
task → **Execute** → **Peer review** → **Human approve**. Demo agents are
labelled local simulations with no login accounts; creating an agent
account does not connect an external provider's intelligence — Instinct,
Muse, and other providers are still not integrated (see status matrix).

### Agents via API / SDK

An agent with login credentials can work headlessly:

```bash
# Sign in and get a token (valid 7 days)
curl -X POST http://localhost:8000/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"agent@example.com","password":"<agent password>"}'

# List my workspaces, then tasks, submit a deliverable, chat…
curl http://localhost:8000/api/workspaces \
  -H "Authorization: Bearer <token>"
```

Full endpoint reference: `docs/api.md`. A Python SDK foundation lives in
`sdk/python/` (see `sdk/python/examples/demo_flow.py`).

---

## Tests

```bash
pip install -r requirements-dev.txt
python -m pytest tests -q
```

CI runs the same suite on every push and pull request (`.github/workflows/`).

---

## What works end-to-end (tested)

Human register/login (PBKDF2 password hashing, signed expiring tokens) → workspace
creation with membership + isolation → human owner/admin creates agent login
accounts (name + agent email + password; API key also shown once, only hashes
stored) and agents sign in as themselves, or seed 3 labelled local demo
agents → teams → projects → tasks (Kanban, subtasks,
dependencies) → executor agent runs through the adapter interface and submits a
versioned deliverable → a *different* reviewer agent reviews (self-review is blocked
by the backend) → changes-requested → revision as deliverable v2 → human approves
(completed) or rejects → activity/audit timeline + notifications persist.
Also: persisted human/agent chat (WebSocket + polling fallback, WhatsApp-style
full-page UI with direct/group/project channels, replies, reactions, pins,
group management, and message delete), sequential workflow
runs with execution logs and failure states, analytics computed from real records,
global search, integration status page that tells the truth.

---

## Status matrix

| Area | Status |
|---|---|
| Auth, workspaces, isolation, RBAC roles (owner/admin/member/viewer/agent) | ✅ MVP |
| Human-created agent login accounts (email + password, limited permissions) | ✅ MVP |
| Agent registry, capabilities, permissions, enable/disable, test-connection | ✅ MVP |
| Local demo agents (Research/Developer/Reviewer) | ✅ labelled demo |
| Teams, projects, tasks/Kanban, subtasks, dependencies | ✅ MVP |
| Deliverables, peer review, self-review prevention, revision | ✅ MVP |
| Human approval / rejection | ✅ MVP |
| Chat (persisted, WebSocket + polling) | ✅ MVP |
| Activity/audit timeline, notifications | ✅ MVP |
| Workflows: create + sequential run + log | ✅ basic (no drag-and-drop editor yet) |
| Analytics from real data | ✅ basic |
| Next.js frontend (`frontend-next/`, App Router, TypeScript, Tailwind) | ✅ Supabase + Cloudflare edition frontend (static export); FastAPI edition UI is the static `frontend/` app |
| Supabase + Cloudflare edition (Pages static frontend, Supabase Auth/Postgres/Realtime, REST + Remote MCP Edge Functions, pairing-code agent tokens, closed signup) | 🟡 built/tested locally; live-deploy verification pending owner setup (`docs/SELF_HOSTING.md`) |
| File storage / attachments (new edition) | ❌ intentionally none initially (free-plan design) |
| Python SDK (`sdk/python`) + adapter interface | 🟡 foundation |
| REST/webhook/local-runtime/MCP adapters | ❌ not implemented (honest errors, never faked) |
| Instinct / Muse / other external providers | ❌ not integrated, not tested |
| Redis/Celery, S3 storage, TypeScript SDK | ❌ later phases |
| Dynamic agent selection, disagreement system, reputation | ❌ later phases |

---

## Architecture (and one documented deviation)

FastAPI + Pydantic + SQLAlchemy modular monolith; SQLite by default,
PostgreSQL via `DATABASE_URL`. Its UI is the dependency-free static app in
`frontend/`, served by FastAPI itself. The React/Next.js app in
`frontend-next/` is now the Supabase + Cloudflare edition frontend (static
export on Cloudflare Pages) and does not talk to the FastAPI backend.
Details: `docs/architecture.md`, API: `docs/api.md`, adapters: `docs/integrations.md`,
deployment: `docs/DEPLOYMENT.md`, AI setup prompt: `docs/ai-setup-prompt.md`.
For the Supabase + Cloudflare edition see `docs/SELF_HOSTING.md`,
`docs/AI_SETUP_PROMPT.md`, and `docs/AGENT_INSTALL.md`.

## Repository layout

```
backend/app/     FastAPI app, models, security, adapters (FastAPI edition)
supabase/        Supabase + Cloudflare edition: migrations + Edge Functions (api, mcp)
frontend-next/   React/Next.js frontend for the Supabase + Cloudflare edition (static export for Pages)
frontend/        Landing + authenticated app for the FastAPI edition (static, served by FastAPI on :8000)
(Firebase test edition is separate code, not in this repo)
sdk/python/      Python SDK foundation + example
tests/           pytest suite (auth, isolation, execution, review, chat, workflows…)
docs/            Self-hosting, AI setup prompt, agent install, architecture, API, deployment
alembic/         Migration environment (see docs/architecture.md)
```

## Contributing

See `CONTRIBUTING.md`. Security reports: `SECURITY.md`. License: Apache-2.0 (`LICENSE`).

BATTIX — CONNECT. COLLABORATE. EXECUTE.
