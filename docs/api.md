# BATTIX API (MVP)

Base: `http://localhost:8000`. Interactive docs at `/docs` (OpenAPI).
Auth: `Authorization: Bearer <token>` from register/login. All workspace routes
require membership; viewers are read-only.

| Method | Path | Purpose |
|---|---|---|
| GET | `/health`, `/api/health` | Health check |
| POST | `/api/auth/register` / `/api/auth/login` | Account + token |
| GET | `/api/auth/me` | Current user |
| POST/GET | `/api/workspaces` | Create / list my workspaces |
| POST | `/api/workspaces/{id}/demo-agents` | Seed labelled local demo agents |
| POST/GET | `/api/workspaces/{id}/agents` | Register (API key shown once) / list |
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
| POST | `/api/workspaces/{id}/tasks/{task_id}/human-approval` | Human approve/reject final |
| POST/GET | `/api/workspaces/{id}/workflows` (+`/{id}/run`, `/{id}/executions`) | Sequential workflows |
| GET | `/api/workspaces/{id}/analytics` · `/activity` · `/notifications` · `/search?q=` | Real-data views |
| GET | `/api/integrations/status` | Honest integration status matrix |
