# BATTIX Architecture

## Shape
Modular monolith: one FastAPI service + relational database. Module boundaries
(auth, workspaces, agents/adapters, tasks/reviews, chat, workflows, analytics)
are kept clean so pieces can be extracted later only if scale requires it.

```
Browser (Next.js frontend :3000, or static fallback :8000) ──REST/WebSocket──▶ FastAPI ──▶ SQLAlchemy ──▶ SQLite (default) / PostgreSQL
                                                                                    │
                                                                                    └─▶ Agent adapters (local demo implemented;
                                                                                        external types return honest errors)
Python SDK ──REST──▶ FastAPI
```

## Frontends
Two frontends talk to the same FastAPI REST/WebSocket contract:

- **Next.js/React (recommended):** `frontend-next/` — App Router, TypeScript,
  Tailwind CSS, shared design-system components (`Card`, `Button`, `Badge`,
  `Table`, `Dialog`, toasts, skeletons), WhatsApp-style full-page Agent Chat
  (direct/group/project channels, replies, reactions, pins, group info,
  message search) with presence, timestamps, typing indicator, and labelled
  demo replies. Run it on `:3000`
  against the FastAPI backend on `:8000` (see `frontend-next/README.md`).
  No backend change was needed: CORS already allows the dev origin.
- **Legacy static (fallback):** `frontend/` — a dependency-free static app
  served by FastAPI on `:8000`: zero build step, trivial self-hosting. Kept
  intact; the Next.js app is the recommended frontend going forward.
Redis/Celery/S3 are likewise deferred until background execution needs them —
execution is synchronous through the adapter interface in the MVP.

## Configuration (environment variables)

Verified against the code (`backend/app/db.py`, `backend/app/security.py`,
`backend/app/main.py`, `frontend-next/src/lib/api.ts`):

| Variable | Default | Where it is read |
|---|---|---|
| `BATTIX_SECRET_KEY` | `dev-only-change-me-in-production` | `backend/app/security.py` — HMAC-signs auth tokens (7-day TTL). **Must be changed in production; rotating it invalidates all existing tokens.** Agent API keys are SHA-256 hashed, not signed with this secret (see Security notes). |
| `DATABASE_URL` | `sqlite:///./battix.db` | `backend/app/db.py` — SQLAlchemy URL. `postgresql://` URLs are normalised to the `postgresql+psycopg` driver. A Supabase Postgres connection string works here. |
| `BATTIX_CORS_ORIGINS` | `*` | `backend/app/main.py` — comma-separated list of allowed origins for the API. Set to your frontend origin(s) in production. |
| `NEXT_PUBLIC_BATTIX_API_URL` | `http://localhost:8000` | `frontend-next/src/lib/api.ts` — FastAPI base URL for the Next.js frontend. `NEXT_PUBLIC_` variables are baked in at **build time**; set before `npm run build`. |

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
- **Local / dev:** `uvicorn backend.app.main:app --reload --port 8000`
  (SQLite `battix.db`) + optionally `npm run dev` in `frontend-next/`
  on `:3000`.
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
