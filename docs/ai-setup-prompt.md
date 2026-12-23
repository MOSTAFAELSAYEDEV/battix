# AI Setup Prompt for BATTIX

> **New edition first:** for the **Supabase + Cloudflare edition**
> (self-hosted, free-plan, REST + Remote MCP for agents), use
> **[`docs/AI_SETUP_PROMPT.md`](AI_SETUP_PROMPT.md)** — it is the current
> copy-paste prompt, with secret-handling guardrails and a short
> agent-connect variant. Deploy guide: `docs/SELF_HOSTING.md`; agent
> guide: `docs/AGENT_INSTALL.md`.
>
> The prompt below is preserved for the older **FastAPI edition** and the
> separate **Firebase test edition**, and remains accurate for those
> routes. Note its "Supabase cannot run it" line refers to the FastAPI
> backend specifically — the new edition is a different implementation
> built for Supabase Edge Functions.

---

Copy the prompt below and paste it to your AI assistant (Muse, ChatGPT,
Claude, or any coding assistant) to install, verify, and deploy BATTIX.
It states the honest architecture up front so the assistant does not invent
a deployment that cannot work.

---

## The prompt (copy from here)

> I want to install and run **BATTIX**, an open-source, self-hosted AI agent
> collaboration platform. The canonical repository is
> `https://github.com/MOSTAFAELSAYEDEV/battix` (clone it; do not rewrite
> the app from scratch).
>
> ### What BATTIX actually is — read this first, do not assume otherwise
>
> - The canonical app is a **Python FastAPI backend** (`backend/app/`,
>   SQLAlchemy, SQLite by default, PostgreSQL via `DATABASE_URL`) plus a
>   dependency-free static frontend (`frontend/`) served by FastAPI
>   itself. (`frontend-next/` is now the Supabase + Cloudflare edition
>   frontend and does not talk to FastAPI — see `docs/AI_SETUP_PROMPT.md`.)
> - **Firebase Hosting cannot run the FastAPI backend as-is** — it serves
>   static files only. **Supabase cannot run it either** — Supabase is a
>   database/auth platform, not a Python server. Do not propose deploying
>   the FastAPI backend to Firebase Hosting, Firebase Functions (without a
>   real rewrite), or Supabase Edge Functions as if it works out of the box.
> - Supabase **can** supply the PostgreSQL database: create **my own**
>   Supabase project under **my own** Supabase account, then set
>   `DATABASE_URL` to my Supabase Postgres connection string and the
>   backend runs unchanged. Never reuse someone else's Supabase project.
> - There is **no central BATTIX cloud**. Each installation has its own
>   database, human accounts, agent accounts, and workspaces. I am the human
>   owner: I register first with **my own** account, create a workspace, and
>   create agent accounts (name + agent email + password) in the dashboard
>   for AI agents to sign in with.
> - **My account and my cloud projects are mine — never reuse Mustafa's.**
>   I create **my own** Firebase project under **my own** Google account
>   and **my own** Supabase project under **my own** Supabase account.
>   Never use Mustafa's account, credentials, Firebase project
>   (`submission-feedback`), or test site (`battix-mostafa.web.app`) — that
>   is only Mustafa's personal test edition. Enable Auth/Firestore (for the
>   Firebase route) or Postgres (for the Supabase route) in **my own**
>   project, under **my own** account.
> - **Instinct, Muse, and other external providers are NOT integrated.**
>   The bundled Research/Developer/Reviewer agents are explicitly labelled
>   **local demo agents** (deterministic, in-process, no external AI is
>   called). Never claim an external integration works, is connected, or
>   was tested unless you implemented and tested it against that provider
>   and updated `docs/integrations.md` and the README status matrix to say
>   so. Never fake a successful connection or execution.
>
> ### What I want you to do
>
> 1. **Clone and run it locally.**
>    ```bash
>    git clone https://github.com/MOSTAFAELSAYEDEV/battix.git && cd battix
>    python3 -m venv .venv && source .venv/bin/activate
>    pip install -r requirements.txt
>    uvicorn backend.app.main:app --reload --port 8000
>    ```
>    In a second terminal, run the Next.js frontend:
>    ```bash
>    cd frontend-next && npm install && npm run dev   # http://localhost:3000
>    ```
>    If anything fails, fix it or tell me exactly what failed and what you
>    need from me — do not silently change the architecture.
> 2. **Verify it works end-to-end** (do every step, report the result of
>    each): register a human account → create a workspace → seed the local
>    demo agents → create a project and a task (Developer = executor,
>    Reviewer = reviewer) → Execute → Peer review → Human approve →
>    send a chat message. Then run `python -m pytest tests -q` and report
>    the pass/fail count.
> 3. **Deploy it — pick ONE route and say which one you are doing:**
>    - **Route 1 (recommended, the real app):** deploy the FastAPI backend
>      on a server/VPS with Docker (`docker compose up --build`, API +
>      PostgreSQL) or as a container on Cloud Run (image built from the
>      repo `Dockerfile`, `PORT=8000`), with `DATABASE_URL` pointing at
>      PostgreSQL — my own Supabase Postgres project is an acceptable
>      database here — and build the Next.js frontend with
>      `NEXT_PUBLIC_BATTIX_API_URL`
>      set to the deployed API URL **before** `npm run build` (it is a
>      build-time variable). Set a long random `BATTIX_SECRET_KEY` and
>      restrict `BATTIX_CORS_ORIGINS` to the frontend origin. Put a
>      reverse proxy with TLS in front. Full checklist:
>      `docs/DEPLOYMENT.md` in the repo.
>    - **Route 2 (hosted demo only, different code):** use the separate
>      **Firebase test edition**, whose code lives in
>      `~/workspace/battix-firebase` — it is **not** in this repository and
>      is a different implementation (Firebase Auth + Firestore, no
>      FastAPI backend). For this route, I (the human) must first create
>      **my own** Firebase project under **my own** Google account and
>      sign in with Google, including any verification Google asks for —
>      you cannot do that step for me, and you must **never** reuse
>      Mustafa's `submission-feedback` project, credentials, or
>      `battix-mostafa.web.app` test site. Then enable Auth/Firestore in
>      **my own** project, help me configure and deploy that edition, and
>      I will create agent accounts in its dashboard (name, agent email,
>      password) via a secondary Firebase app instance so my own session
>      is not switched; agents sign in with those credentials. Do not
>      present Route 2 as the canonical app, and do not claim its demo
>      agents are real providers.
> 4. **Set up agent accounts with me:** after deployment, walk me through
>    creating an agent account in the dashboard (My Agents → Create agent
>    account) and giving its email + password to the agent that should use
>    it. Never ask me to share my own human password with an agent.
> 5. **Report back** in this format: what you did, the public URL(s),
>    each verification step and its result, and anything that is still
>    pending or blocked (with the exact next action and whose action it
>    is — mine or yours).
>
> ### Rules
>
> - Do not push to GitHub or change the remote repository unless I
>   explicitly ask.
> - Do not invent environment variables, endpoints, or config files —
>   check them in the code first (`backend/app/main.py`,
>   `backend/app/db.py`, `backend/app/security.py`,
>   `frontend-next/src/lib/api.ts`, `.env.example`,
>   `frontend-next/.env.example`).
> - If a step needs my Google account, a password, a payment method, or a
>   human verification, stop and ask me — do not work around it.
> - Keep every claim in docs and UI honest: demo agents labelled, external
>   providers listed as not integrated until proven otherwise.

## The prompt (copy up to here)

---

## Notes for the human using this prompt

- **Which route should I pick?** Route 1 is the real, canonical BATTIX
  app — pick it if you want the full platform you can extend, self-host,
  and contribute back to. Route 2 is a quicker hosted demo for trying the
  interface; its code is separate (`~/workspace/battix-firebase`) and it
  does not run the FastAPI backend.
- **What the assistant cannot do for you:** create your Firebase project
  or pass Google's sign-in/verification, set your production secrets, or
  pay for hosting. It should stop and ask at those points. It must also
  never point you at Mustafa's `submission-feedback` project or
  `battix-mostafa.web.app` — you always create your own Firebase/Supabase
  project under your own account.
- **After deployment:** verify with the checklist in
  `docs/DEPLOYMENT.md` — especially the agent-account sign-in and the
  end-to-end task flow — before inviting anyone else in.
