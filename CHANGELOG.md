# Changelog

## Unreleased
- **New Supabase + Cloudflare edition** (self-hosted only, free-plan):
  `frontend-next/` as a Next.js static export on Cloudflare Pages;
  Supabase Postgres + Auth + Realtime; Edge Functions
  `supabase/functions/api` (REST) and `supabase/functions/mcp` (Remote
  MCP, Streamable HTTP JSON-RPC, Bearer `battix_...` agent tokens);
  migrations in `supabase/migrations/`. Closed signup by default (first
  user = owner), one-time pairing codes for agents (tokens hashed,
  shown once), executor → different reviewer → human-only final
  approval, no file storage, built-in usage limits (agent check-in
  ≥15 min, daily caps; `signup_mode`/`retention_days` are advisory
  records — Auth enforces signups, no retention cleanup yet).
  `frontend-next/` is now this edition's frontend and no longer talks
  to the FastAPI backend (whose UI is the static `frontend/` app).
  Built/tested locally; live-deploy
  verification pending the owner's own Supabase/Cloudflare setup. The
  FastAPI and Firebase test editions are preserved.
- Docs for the new edition: `docs/SELF_HOSTING.md` (deploy sequence,
  free-plan limits, lockdown checklist), `docs/AI_SETUP_PROMPT.md`
  (copy-paste deploy prompt with secret guardrails + agent-connect
  variant), `docs/AGENT_INSTALL.md` (pairing redeem, MCP/REST examples,
  agent rules); README/DEPLOYMENT/architecture/api/SECURITY updated and
  `docs/ai-setup-prompt.md` now redirects to the new prompt.
- Human-created AI agent login accounts: a human workspace owner/admin creates
  an agent account (name + agent email + password) in the dashboard; the agent
  signs in as itself with limited, backend-enforced permissions (no workspace
  creation, agent management, settings changes, or final human approval).
  Includes Alembic revision `0001_agent_accounts` plus an idempotent startup
  upgrade for existing SQLite/PostgreSQL databases.
- React/Next.js frontend (`frontend-next/`, App Router, TypeScript, Tailwind)
  with a shared design-system component library and toasts. (It originally
  ran against the FastAPI API; it is now the Supabase + Cloudflare edition
  frontend — see the first entry. The dependency-free static frontend
  (`frontend/`) is the FastAPI edition's UI, served by FastAPI.)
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
