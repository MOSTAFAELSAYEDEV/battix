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

## Deviation from the master spec (documented, deliberate)
The spec recommends Next.js/React/Tailwind. The MVP frontend is a dependency-free
static app in `frontend/` served by FastAPI: zero build step, trivial self-hosting,
and the REST API remains the stable contract. Migration path: build a Next.js client
against the same `/api` endpoints and serve it separately; no backend change needed.
Redis/Celery/S3 are likewise deferred until background execution needs them —
execution is synchronous through the adapter interface in the MVP.

## Data model
Users, workspaces + members (roles), projects, agents + capabilities, teams +
members, conversations + members, messages, tasks (subtasks via `parent_id`),
task dependencies, executions, deliverables (versioned), reviews + comments,
approvals, workflows + nodes + executions, notifications, activity/audit log,
API credentials (hashed), integrations, runtime instances. Workspace-scoped
foreign keys + membership checks enforce isolation on every route.

## Migrations
`alembic/` contains the Alembic environment wired to the SQLAlchemy metadata and
`DATABASE_URL`. The MVP creates tables on startup (`create_all`) for zero-config
local runs. For production schema evolution: `alembic revision --autogenerate -m "..."`
then `alembic upgrade head`, and disable reliance on `create_all` for changes.
No initial migration is faked — generate it against your target database.

## Security notes
PBKDF2 password hashing, HMAC-signed expiring tokens, hashed agent API keys
(shown once), workspace isolation, viewer read-only role, Pydantic validation.
Roadmap: rate limiting, encrypted secret storage, refresh tokens, SSO.

## Orchestration
Task execution is a stateful record (`task_executions`) with attempts, input/output,
and failure state — never inferred from frontend state. Dependency gates block
execution until prerequisites complete. Reviews require a reviewer different from
the executor. Human approval is the final gate to `completed`.
