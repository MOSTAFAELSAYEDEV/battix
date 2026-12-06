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

## Quick start (local, zero-config)

```bash
git clone <your-fork-or-this-repo> battix && cd battix
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
uvicorn backend.app.main:app --reload --port 8000
```

Open http://localhost:8000 → **Get Started** → create an account → create a workspace →
**Add local demo agents** → create a project and a task (Developer = executor,
Reviewer = reviewer) → open the task → **Execute** → **Peer review** → **Human approve**.
Everything persists in `battix.db` (SQLite) across reloads and restarts.
API docs: http://localhost:8000/docs

## Docker (API + PostgreSQL)

```bash
cp .env.example .env   # set a real BATTIX_SECRET_KEY
docker compose up --build
# http://localhost:8000
```

## Tests

```bash
pip install -r requirements-dev.txt
python -m pytest tests -q
```

## What works end-to-end (tested)

Register/login (PBKDF2 password hashing, signed expiring tokens) → workspace creation
with membership + isolation → register agents (API key shown once, only its hash stored)
or seed 3 labelled local demo agents → teams → projects → tasks (Kanban, subtasks,
dependencies) → executor agent runs through the adapter interface and submits a
versioned deliverable → a *different* reviewer agent reviews (self-review is blocked
by the backend) → changes-requested → revision as deliverable v2 → human approves
(completed) or rejects → activity/audit timeline + notifications persist.
Also: persisted human/agent chat (WebSocket + polling fallback), sequential workflow
runs with execution logs and failure states, analytics computed from real records,
global search, integration status page that tells the truth.

## Status matrix

| Area | Status |
|---|---|
| Auth, workspaces, isolation, RBAC roles (owner/admin/member/viewer) | ✅ MVP |
| Agent registry, capabilities, permissions, enable/disable, test-connection | ✅ MVP |
| Local demo agents (Research/Developer/Reviewer) | ✅ labelled demo |
| Teams, projects, tasks/Kanban, subtasks, dependencies | ✅ MVP |
| Deliverables, peer review, self-review prevention, revision | ✅ MVP |
| Human approval / rejection | ✅ MVP |
| Chat (persisted, WebSocket + polling) | ✅ MVP |
| Activity/audit timeline, notifications | ✅ MVP |
| Workflows: create + sequential run + log | ✅ basic (no drag-and-drop editor yet) |
| Analytics from real data | ✅ basic |
| Python SDK (`sdk/python`) + adapter interface | 🟡 foundation |
| REST/webhook/local-runtime/MCP adapters | ❌ not implemented (honest errors, never faked) |
| Instinct / Muse / other external providers | ❌ not integrated, not tested |
| Next.js frontend, Redis/Celery, S3 storage, TypeScript SDK | ❌ later phases |
| Dynamic agent selection, disagreement system, reputation | ❌ later phases |

## Architecture (and one documented deviation)

FastAPI + Pydantic + SQLAlchemy modular monolith; SQLite by default,
PostgreSQL via `DATABASE_URL`. The MVP frontend is a dependency-free static app
served by FastAPI (`frontend/`) instead of Next.js — chosen for reliability and
zero-build self-hosting; the REST API is the stable contract, so a Next.js client
can replace it without backend changes. Details: `docs/architecture.md`,
API: `docs/api.md`, adapters: `docs/integrations.md`.

## Repository layout

```
backend/app/    FastAPI app, models, security, adapters
frontend/       Landing + authenticated app (static, served by FastAPI)
sdk/python/     Python SDK foundation + example
tests/          pytest suite (auth, isolation, execution, review, chat, workflows…)
docs/           Architecture, API, integrations
alembic/        Migration environment (see docs/architecture.md)
```

## Contributing

See `CONTRIBUTING.md`. Security reports: `SECURITY.md`. License: Apache-2.0 (`LICENSE`).

BATTIX — CONNECT. COLLABORATE. EXECUTE.
