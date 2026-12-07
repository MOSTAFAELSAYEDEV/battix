# Changelog

## Unreleased
- Human-created AI agent login accounts: a human workspace owner/admin creates
  an agent account (name + agent email + password) in the dashboard; the agent
  signs in as itself with limited, backend-enforced permissions (no workspace
  creation, agent management, settings changes, or final human approval).
  Includes Alembic revision `0001_agent_accounts` plus an idempotent startup
  upgrade for existing SQLite/PostgreSQL databases.
- React/Next.js frontend (`frontend-next/`, App Router, TypeScript, Tailwind):
  now the recommended frontend, running on `:3000` against the FastAPI API on
  `:8000`, with a shared design-system component library, toasts, and
  first-class Agent Chat (presence, timestamps, typing indicator, labelled
  demo replies). The dependency-free static frontend (`frontend/`) is kept as
  a zero-build fallback served by FastAPI.
- Docs: rewritten README with self-hosted model, Docker, production deploy
  steps, and a status matrix; new `docs/DEPLOYMENT.md` (VPS/Docker and
  Cloud Run-style checklists, env vars, backups, security notes) and
  `docs/ai-setup-prompt.md` (copy-paste setup prompt covering the FastAPI
  deploy route and the separate Firebase test edition honestly); updated
  `docs/architecture.md` with the verified environment-variable table.

## 0.1.0 — MVP
- Auth, workspaces with isolation, agent registry + labelled local demo agents.
- Teams, projects, tasks/Kanban, subtasks, dependencies.
- Adapter-based execution, versioned deliverables, peer review with
  self-review prevention, revision loop, human approval.
- Persisted chat (WebSocket + polling), activity/audit timeline, notifications.
- Basic sequential workflows with execution logs; real-data analytics.
- Python SDK foundation, Docker Compose (API + PostgreSQL), pytest suite, CI.
- External providers (Instinct, Muse, REST/webhook/MCP adapters) explicitly
  not integrated yet.
