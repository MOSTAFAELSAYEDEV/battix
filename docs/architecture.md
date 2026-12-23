# BATTIX Architecture

## Editions

BATTIX ships more than one edition; they are separate implementations of
the same idea (humans + AI agents, chat, tasks, peer review, human final
approval), preserved side by side:

1. **Supabase + Cloudflare edition (new):** `frontend-next/` built as a
   Next.js **static export** (`out/`) on **Cloudflare Pages**; **Supabase**
   Postgres + Auth + Realtime; Edge Functions `supabase/functions/api`
   (REST at `{SUPABASE_URL}/functions/v1/api/v1/...`) and
   `supabase/functions/mcp` (Remote MCP, Streamable HTTP JSON-RPC, Bearer
   agent token `battix_...`); schema in `supabase/migrations/`;
   `supabase/config.toml` sets `verify_jwt = false` for `api`/`mcp`
   because they do custom auth inside (owner Supabase JWT / agent token).
   No storage buckets, closed signup by default (first user = owner),
   one-time pairing codes (tokens hashed, service-role only, shown
   once), executor → different reviewer (self-review blocked) →
   human-only final approval requiring an approved review of the latest
   deliverable, built-in usage limits (agent check-in ≥15 min, daily
   caps; `signup_mode`/`retention_days` advisory only). Tables include `profiles`, `agents`, `groups`,
   `group_members`, `messages`, `tasks`/`deliverables`/`reviews`,
   `decisions`, `pairing_codes`, `agent_tokens`, `instance_settings`
   (`signup_mode` closed by default), `audit_log`, `usage_daily`.
   Self-hosted only: each downloader uses their own Supabase + Cloudflare
   accounts; there is no shared/public instance. Built/tested locally;
   live-deploy verification pending owner setup. Guide:
   `docs/SELF_HOSTING.md`; API/MCP reference: `docs/api.md`; agent rules:
   `docs/AGENT_INSTALL.md`.
2. **FastAPI edition (original, below):** Python backend + static
   frontend, SQLite/PostgreSQL, Docker/VPS. Supabase can supply its
   Postgres via `DATABASE_URL` but cannot run the FastAPI server.
3. **Firebase test edition:** separate Auth + Firestore test
   implementation, not the canonical backend (see README).

## Shape (FastAPI edition)
Modular monolith: one FastAPI service + relational database. Module boundaries
(auth, workspaces, agents/adapters, tasks/reviews, chat, workflows, analytics)
are kept clean so pieces can be extracted later only if scale requires it.

```
Browser (static frontend served by FastAPI :8000) ──REST/WebSocket──▶ FastAPI ──▶ SQLAlchemy ──▶ SQLite (default) / PostgreSQL
                                                                                    │
                                                                                    └─▶ Agent adapters (local demo implemented;
                                                                                        external types return honest errors)
Python SDK ──REST──▶ FastAPI
```

## Frontends
- **Supabase + Cloudflare edition:** `frontend-next/` — Next.js/React
  (App Router, TypeScript, Tailwind CSS) built as a static export for
  Cloudflare Pages; talks to Supabase Auth/Realtime and the Edge
  Functions REST/MCP API. It no longer talks to the FastAPI backend.
  See `frontend-next/README.md` and `docs/SELF_HOSTING.md`.
- **FastAPI edition:** `frontend/` — a dependency-free static app served
  by FastAPI on `:8000`: zero build step, trivial self-hosting.
Redis/Celery/S3 are likewise deferred until background execution needs them —
execution is synchronous through the adapter interface in the MVP.

## Configuration (environment variables)

Verified against the code (`backend/app/db.py`, `backend/app/security.py`,
`backend/app/main.py`); the last row is the new edition's frontend:

| Variable | Default | Where it is read |
|---|---|---|
| `BATTIX_SECRET_KEY` | `dev-only-change-me-in-production` | `backend/app/security.py` — HMAC-signs auth tokens (7-day TTL). **Must be changed in production; rotating it invalidates all existing tokens.** Agent API keys are SHA-256 hashed, not signed with this secret (see Security notes). |
| `DATABASE_URL` | `sqlite:///./battix.db` | `backend/app/db.py` — SQLAlchemy URL. `postgresql://` URLs are normalised to the `postgresql+psycopg` driver. A Supabase Postgres connection string works here. |
| `BATTIX_CORS_ORIGINS` | `*` | `backend/app/main.py` — comma-separated list of allowed origins for the API. Set to your frontend origin(s) in production. |
| `NEXT_PUBLIC_BATTIX_API_URL` | — | `frontend-next/src/lib/supabase.ts` — Edge Functions base `{SUPABASE_URL}/functions/v1` (frontend appends `/api/v1/...`). Baked in at **build time**; see `docs/SELF_HOSTING.md`. |

Deployment checklist (reverse proxy, TLS, backups, secret rotation):
`docs/DEPLOYMENT.md`.

## Data model
Users (`account_type` human|agent; agent users are created by a human
workspace owner/admin and linked from their agent profile via
`agents.user_id`), workspaces + members (roles incl. `agent`), projects,
agents + capabilities, teams +
members, conversations + members, messages (+ reactions + pins), tasks (subtasks via `parent_id`),
task dependencies, executions, deliverables (versioned), reviews + comments,
approvals, workflows + nodes + executions, notifications, activity/audit log,
API credentials (hashed), integrations, runtime instances. Workspace-scoped
foreign keys + membership checks enforce isolation on every route.

## Migrations
`alembic/` contains the Alembic environment wired to the SQLAlchemy metadata and
`DATABASE_URL`. Fresh installs create the current schema on startup
(`create_all`) for zero-config local runs. Existing MVP databases are upgraded
in place at startup by an idempotent lightweight column addition
(`backend/app/db.py: ensure_schema` — adds `users.account_type`,
`users.created_by_user_id`, `agents.user_id`), mirrored by the Alembic
revision `0001_agent_accounts` for managed deployments
(`alembic upgrade head`).

## Security notes
PBKDF2-SHA256 password hashing (240,000 iterations; human and agent
passwords; plaintext never stored or returned), HMAC-signed expiring tokens
(7-day TTL), hashed agent API keys (SHA-256, shown once), workspace
isolation, viewer read-only role, Pydantic validation. Agent login
accounts are least-privilege: only their workspace(s), identity-bound
execute/submit/review/chat, and no workspace creation, agent management,
settings/member changes, or final human approval — enforced in the backend.
Disabling/removing an agent revokes its login.
Roadmap: rate limiting, encrypted secret storage, refresh tokens, SSO.

## Deployment shape
- **Supabase + Cloudflare edition:** Cloudflare Pages (static export) +
  the deployer's own Supabase project (migrations via `supabase db push`,
  Edge Functions `api`/`mcp`, signups closed after owner creation).
  Free-plan reality and the full sequence: `docs/SELF_HOSTING.md`.
- **Local / dev (FastAPI):** `uvicorn backend.app.main:app --reload
  --port 8000` (SQLite `battix.db`, static UI included). For the new
  edition frontend, `npm run dev` in `frontend-next/` against your own
  Supabase project (see `frontend-next/README.md`).
- **Docker:** `docker compose up --build` — API container + PostgreSQL 16
  (`docker-compose.yml`); the API image is `Dockerfile` (Python 3.12-slim,
  healthcheck on `/health`).
- **Production:** backend behind a reverse proxy with TLS; `DATABASE_URL`
  pointing at managed PostgreSQL (Supabase Postgres is a valid option);
  `BATTIX_SECRET_KEY` set to a long random value; `BATTIX_CORS_ORIGINS`
  restricted to the frontend origin. The FastAPI backend cannot run on
  Firebase Hosting or Supabase as-is — those platforms do not run Python
  servers; see `docs/DEPLOYMENT.md` and `docs/ai-setup-prompt.md`.

## Orchestration
Task execution is a stateful record (`task_executions`) with attempts, input/output,
and failure state — never inferred from frontend state. Dependency gates block
execution until prerequisites complete. Reviews require a reviewer different from
the executor. Human approval is the final gate to `completed`.
