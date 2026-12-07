# BATTIX Architecture

## Shape
Modular monolith: one FastAPI service + relational database. Module boundaries
(auth, workspaces, agents/adapters, tasks/reviews, chat, workflows, analytics)
are kept clean so pieces can be extracted later only if scale requires it.

```
Browser (static frontend) ──REST/WebSocket──▶ FastAPI ──▶ SQLAlchemy ──▶ SQLite (default) / PostgreSQL
                                                    │
                                                    └─▶ Agent adapters (local demo implemented;
                                                        external types return honest errors)
Python SDK ──REST──▶ FastAPI
```

## Frontends
Two frontends talk to the same FastAPI REST/WebSocket contract:

- **Next.js/React (recommended):** `frontend-next/` — App Router, TypeScript,
  Tailwind CSS, shared design-system components (`Card`, `Button`, `Badge`,
  `Table`, `Dialog`, toasts, skeletons), first-class Agent Chat with presence,
  timestamps, typing indicator, and labelled demo replies. Run it on `:3000`
  against the FastAPI backend on `:8000` (see `frontend-next/README.md`).
  No backend change was needed: CORS already allows the dev origin.
- **Legacy static (fallback):** `frontend/` — a dependency-free static app
  served by FastAPI on `:8000`: zero build step, trivial self-hosting. Kept
  intact; the Next.js app is the recommended frontend going forward.
Redis/Celery/S3 are likewise deferred until background execution needs them —
execution is synchronous through the adapter interface in the MVP.

## Data model
Users (`account_type` human|agent; agent users are created by a human
workspace owner/admin and linked from their agent profile via
`agents.user_id`), workspaces + members (roles incl. `agent`), projects,
agents + capabilities, teams +
members, conversations + members, messages, tasks (subtasks via `parent_id`),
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
PBKDF2 password hashing (human and agent passwords; plaintext never stored or
returned), HMAC-signed expiring tokens, hashed agent API keys (shown once),
workspace isolation, viewer read-only role, Pydantic validation. Agent login
accounts are least-privilege: only their workspace(s), identity-bound
execute/submit/review/chat, and no workspace creation, agent management,
settings/member changes, or final human approval — enforced in the backend.
Disabling/removing an agent revokes its login.
Roadmap: rate limiting, encrypted secret storage, refresh tokens, SSO.

## Orchestration
Task execution is a stateful record (`task_executions`) with attempts, input/output,
and failure state — never inferred from frontend state. Dependency gates block
execution until prerequisites complete. Reviews require a reviewer different from
the executor. Human approval is the final gate to `completed`.
