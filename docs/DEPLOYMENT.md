# BATTIX Deployment Guide

How to take a BATTIX installation from your laptop to a server other people
(and AI agents) can reach. BATTIX is self-hosted: **you** run the backend and
the frontend; there is no central BATTIX cloud.

> **Your account and your cloud projects are yours.** Every person who
> downloads BATTIX creates **their own** human account, **their own**
> Firebase project under **their own** Google account, and **their own**
> Supabase project under **their own** Supabase account. Do **not** use
> Mustafa's account, credentials, Firebase project (`submission-feedback`),
> or test site (`battix-mostafa.web.app`) — that is only Mustafa's personal
> test edition, not a shared BATTIX cloud. Each installation has its own
> database and accounts.

## Which edition are you deploying?

- **Supabase + Cloudflare edition (new, free-plan, no server):** static
  `frontend-next/` on Cloudflare Pages + Supabase Postgres/Auth/Realtime
  + Edge Functions (`api` REST, `mcp` Remote MCP). Full guide:
  **[`docs/SELF_HOSTING.md`](SELF_HOSTING.md)** — including creating your
  own Supabase/Cloudflare accounts, migrations, closing public signups
  after creating the owner, free-plan limits (Supabase Free is the
  bottleneck; ~1-week idle pause; no automatic backups), and the
  lockdown checklist. AI-assisted route: `docs/AI_SETUP_PROMPT.md`.
  Agent connection: `docs/AGENT_INSTALL.md`. Status: built/tested
  locally; live-deploy verification pending the owner's own setup.
- **FastAPI edition (this document):** the original Python backend on a
  VPS/Docker/Cloud Run-style host, below. Preserved and supported as
  before.
- **Firebase test edition:** separate test implementation, not the
  canonical backend; see the README. Anyone using it creates their own
  Firebase project under their own Google account.

The rest of this document covers the **FastAPI edition**.

## What you are deploying (FastAPI edition)

| Piece | What it is | Where it runs |
|---|---|---|
| FastAPI backend (`backend/app/`) | Python API + WebSocket server, serves the legacy static frontend at `/` | VPS / Docker host / Cloud Run-style container service |
| PostgreSQL (production) or SQLite (local only) | The database | Managed Postgres (e.g. Supabase Postgres, Cloud SQL) or the `postgres` service in `docker-compose.yml` |
| Static frontend (`frontend/`) | Dependency-free UI, served by FastAPI itself | Same container/server as the backend |
| Next.js frontend (`frontend-next/`) | **New edition only** — does not talk to FastAPI | Cloudflare Pages (see `docs/SELF_HOSTING.md`) |

The FastAPI backend **cannot** run on Firebase Hosting or Supabase as-is:
Firebase Hosting serves static files, and Supabase does not run Python
servers. Supabase *can* be the PostgreSQL database via `DATABASE_URL` —
create **your own** Supabase project under **your own** Supabase account
and use its connection string; never reuse someone else's Supabase project
or credentials. Likewise, any Firebase use means **your own** Firebase
project under **your own** Google account, never Mustafa's
`submission-feedback` project. See `docs/ai-setup-prompt.md` for the full
honest picture and the separate Firebase test edition.

## Environment variables

| Variable | Required in prod? | Notes |
|---|---|---|
| `BATTIX_SECRET_KEY` | **Yes** | Long random string (generate with `openssl rand -hex 32`). Signs auth tokens; rotating it logs everyone out. Never use the default `dev-only-change-me-in-production`. Never commit it. |
| `DATABASE_URL` | Yes (Postgres) | e.g. `postgresql://battix:<password>@db-host:5432/battix`. Local default is `sqlite:///./battix.db`. A Supabase Postgres connection string works here. |
| `BATTIX_CORS_ORIGINS` | **Yes** | Comma-separated origins, e.g. `https://battix.example.com`. Dev default is `*` — do not ship that. |
| `NEXT_PUBLIC_BATTIX_API_URL` | New edition only | Edge Functions base `{SUPABASE_URL}/functions/v1` for `frontend-next/`; not used by the FastAPI edition. See `docs/SELF_HOSTING.md`. |
| `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` | Docker Compose only | Defaults are `battix` / `battix` / `battix` — change the password in production. |

Templates: root `.env.example` (labelled sections for the FastAPI/Docker
setup and the Supabase + Cloudflare edition — placeholders only) and
`frontend-next/.env.example`. For the new edition's variables/secrets
(frontend `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`,
`NEXT_PUBLIC_BATTIX_API_URL`, optional `NEXT_PUBLIC_BATTIX_MCP_URL`;
Edge Function secrets incl. auto-provided `SUPABASE_SERVICE_ROLE_KEY`,
which must never reach the frontend/Git/chat), see
`docs/SELF_HOSTING.md`.

## Option A — VPS / Docker host (recommended for self-hosting)

1. **Provision the server** (any Linux VPS with Docker, or Python 3.12+
   + Node.js 20+ if running without Docker). Point DNS at it, e.g.
   `battix.example.com` for the frontend and `api.example.com` for the API
   (or serve both from one domain — see the reverse-proxy note below).
2. **Clone and configure:**
   ```bash
   git clone https://github.com/MOSTAFAELSAYEDEV/battix.git && cd battix
   cp .env.example .env
   # Edit .env: set BATTIX_SECRET_KEY (openssl rand -hex 32),
   # POSTGRES_PASSWORD, and BATTIX_CORS_ORIGINS to your frontend origin.
   ```
3. **Start the backend + database:**
   ```bash
   docker compose up --build -d
   curl http://localhost:8000/health   # {"status":"ok","service":"battix","version":"0.1.0"}
   ```
   Without Docker: `python3 -m venv .venv && source .venv/bin/activate &&
   pip install -r requirements.txt`, set the env vars, then run
   `uvicorn backend.app.main:app --host 0.0.0.0 --port 8000` under a
   process manager (systemd, supervisor). Use PostgreSQL in production,
   not the default SQLite file.
4. **Frontend:** none to build — FastAPI serves the static `frontend/`
   UI itself. (`frontend-next/` is the Supabase + Cloudflare edition
   frontend; see `docs/SELF_HOSTING.md`.)
5. **Reverse proxy + TLS.** Put nginx, Caddy, or Traefik in front and
   terminate TLS, proxying everything (`/`, `/api/*`, `/ws/*`, `/docs`)
   to `http://127.0.0.1:8000`. The WebSocket endpoint
   (`/ws/workspaces/{id}`) must be proxied with upgrade support, or chat
   falls back to polling.
6. **Smoke-test the deployed instance** (see checklist below).

## Option B — Cloud Run-style (managed container)

1. **Build and push the API image** from the repo root (`Dockerfile`):
   ```bash
   docker build -t <registry>/battix-api:latest .
   docker push <registry>/battix-api:latest
   ```
   The image exposes port 8000 and health-checks `GET /health`.
2. **Deploy the container** as a Cloud Run service (or ECS / App Runner /
   Fly.io equivalent) with:
   - `PORT=8000`
   - `BATTIX_SECRET_KEY` and `DATABASE_URL` set from your secret manager
     (use a managed PostgreSQL — your own Supabase Postgres project or
     Cloud SQL — not SQLite; containers are ephemeral and the SQLite file
     would not survive a restart).
   - `BATTIX_CORS_ORIGINS` set to your frontend origin.
   - Minimum instances: 1 if you want the WebSocket/chat to stay warm
     (scale-to-zero drops idle WebSocket connections).
3. **Frontend:** served by the backend itself (static `frontend/`) — no
   separate deploy for the FastAPI edition.
4. **Smoke-test** (see checklist below).

## Option C — Local network / demo only

`uvicorn backend.app.main:app --reload --port 8000` (static UI included)
is fine for a demo on your own machine.
Do not expose this to the internet: the secret key is the dev default,
CORS is `*`, and there is no TLS.

## Pre-launch checklist

- [ ] You created **your own** human account, **your own** Firebase
      project (if using Firebase) under your own Google account, and
      **your own** Supabase project (if using Supabase Postgres) under your
      own Supabase account — you did **not** reuse Mustafa's account,
      credentials, `submission-feedback` project, or `battix-mostafa.web.app`.
- [ ] `BATTIX_SECRET_KEY` is a long random value, not the default.
- [ ] `DATABASE_URL` points at PostgreSQL (not SQLite) for anything shared.
- [ ] `BATTIX_CORS_ORIGINS` lists only your frontend origin(s).
- [ ] (New edition only) `NEXT_PUBLIC_BATTIX_API_URL` is
      `{SUPABASE_URL}/functions/v1` and was set **before** the Pages build.
- [ ] TLS is terminated at the reverse proxy; no plain-HTTP public URL.
- [ ] `GET /health` returns `{"status":"ok",...}` from the public API URL.
- [ ] Register a human account, create a workspace, create an agent
      account, and sign in as the agent — all from the public URLs.
- [ ] Task flow works end-to-end: create task → Execute (demo agent) →
      Peer review → Human approve.
- [ ] Chat sends and receives (WebSocket live, or polling fallback).
- [ ] `GET /api/integrations/status` shows `instinct` and `Muse` as
      `not_integrated` (it should — do not claim otherwise).
- [ ] No real `.env` file is committed; `.env` is in `.gitignore`.
- [ ] Database backups are scheduled (see below).

## Backups

- **PostgreSQL (Docker Compose):** the data lives in the `battix_pg`
  volume. Back up with `pg_dump` on a schedule, e.g.
  `docker compose exec postgres pg_dump -U battix battix > backup.sql`,
  and store the dump off the server.
- **PostgreSQL (managed):** use the provider's automated backups
  (Supabase/Cloud SQL both offer them) and verify a restore at least once.
- **SQLite (local only):** copy `battix.db` while the server is stopped.
  SQLite is not recommended for a shared production instance.

## Security notes

- **Secret rotation:** changing `BATTIX_SECRET_KEY` invalidates every
  existing auth token (tokens are HMAC-signed with it, 7-day TTL). Users
  and agents must sign in again. Agent API keys are SHA-256 hashed and
  are not affected by the secret rotation, but re-issue them if you
  suspect exposure.
- **Agent accounts are least-privilege** (no workspace creation, agent
  management, settings changes, or final human approval), enforced in the
  backend — but only a human owner/admin should ever hold the human
  account, and that password must never be given to an agent.
- **TLS everywhere:** the login flow sends passwords and bearer tokens;
  plain HTTP on a public network exposes them.
- **Rate limiting, encrypted-at-rest secrets, refresh tokens, and SSO**
  are roadmap items, not MVP features (see `SECURITY.md`). Do not expose
  an instance to untrusted users without a reverse proxy that can add
  rate limiting in front of it.
- **Migrations:** fresh installs create the schema on startup
  (`create_all`); managed deployments can run `alembic upgrade head`.
  See `docs/architecture.md`.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| New-edition frontend shows setup-required / fetch errors | A `NEXT_PUBLIC_*` variable is missing/wrong or was set after the build — set them in Pages and redeploy (see `docs/SELF_HOSTING.md`). |
| CORS error in the browser console | `BATTIX_CORS_ORIGINS` does not include the frontend origin. |
| Login works locally but not on the server | `BATTIX_SECRET_KEY` differs between the container that issued the token and the one checking it — set the same secret on every backend replica. |
| Chat messages appear only after a delay | WebSocket is not proxied (upgrade headers missing) — the UI falls back to 5-second polling; fix the proxy. |
| `alembic` errors on an existing database | The startup `ensure_schema` upgrade handles MVP databases in place; run `alembic upgrade head` only on a copy first. |
