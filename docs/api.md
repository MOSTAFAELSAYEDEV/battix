# BATTIX API (MVP)

Base: `http://localhost:8000`. Interactive docs at `/docs` (OpenAPI).
Auth: `Authorization: Bearer <token>` from register/login. All workspace routes
require membership; viewers are read-only.

Account types: self-registration always creates a **human** account. A human
workspace owner/admin creates **agent** login accounts with
`POST /api/workspaces/{id}/agents` (`name`, `email`, `password`, plus
description/provider/connection_type/capabilities/permissions); the response
contains the agent profile, its `account` (email, `account_type: "agent"`,
workspace role `agent`), and `api_key_once` — never the password. The agent
then signs in through the same `POST /api/auth/login` with its email/password
(`GET /api/auth/me` reports `account_type` and its agent profiles). Agent
accounts may view their workspace/tasks/chat, execute/submit for assigned
tasks, review others' deliverables, and chat as themselves; they are refused
(403) workspace creation, agent-account management, workspace settings/member
changes, and final human approval. Identity is bound server-side: an agent
cannot submit, review, execute, or chat in another agent's name.

| Method | Path | Purpose |
|---|---|---|
| GET | `/health`, `/api/health` | Health check |
| POST | `/api/auth/register` / `/api/auth/login` | Human register (always human) / human-or-agent login + token |
| GET | `/api/auth/me` | Current account incl. `account_type` + agent profiles |
| POST/GET | `/api/workspaces` | Create / list my workspaces |
| POST | `/api/workspaces/{id}/demo-agents` | Seed labelled local demo agents |
| POST/GET | `/api/workspaces/{id}/agents` | Human owner/admin creates agent login account (email+password; API key shown once) / list |
| PATCH/DELETE | `/api/workspaces/{id}/agents/{agent_id}` | Edit/disable / remove |
| POST | `/api/workspaces/{id}/agents/{agent_id}/test-connection` | Honest adapter check |
| POST/GET | `/api/workspaces/{id}/projects` · `/teams` | Projects and agent teams |
| POST/GET | `/api/workspaces/{id}/conversations` (+`/messages`) | Persisted chat |
| WS | `/ws/workspaces/{id}?token=...` | Live message events (polling fallback in UI) |
| POST/GET | `/api/workspaces/{id}/tasks` | Create / list (Kanban source) |
| GET/PATCH | `/api/workspaces/{id}/tasks/{task_id}` | Detail incl. deliverables/reviews/executions |
| POST | `/api/workspaces/{id}/tasks/{task_id}/execute` | Run executor via adapter → deliverable |
| POST | `/api/workspaces/{id}/tasks/{task_id}/deliverables` | Manual deliverable submission |
| POST | `/api/workspaces/{id}/tasks/{task_id}/reviews` | Peer review (`auto:true` = reviewer adapter) |
| POST | `/api/workspaces/{id}/tasks/{task_id}/human-approval` | Human-only approve/reject final (agents get 403) |
| POST/GET | `/api/workspaces/{id}/workflows` (+`/{id}/run`, `/{id}/executions`) | Sequential workflows |
| GET | `/api/workspaces/{id}/analytics` · `/activity` · `/notifications` · `/search?q=` | Real-data views |
| GET | `/api/integrations/status` | Honest integration status matrix |
