# BATTIX Frontend — React / Next.js

React + Next.js (App Router, TypeScript, Tailwind CSS) frontend for the
Python FastAPI backend in the repo root. It talks only to the existing
REST/WebSocket contract in `docs/api.md` — no new backend endpoints.

## Run (two servers)

Terminal 1 — backend (from the repo root):

```bash
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
uvicorn backend.app.main:app --reload --port 8000
```

Terminal 2 — frontend (from this directory):

```bash
npm install
cp .env.example .env.local   # optional; default API URL is http://localhost:8000
npm run dev                  # http://localhost:3000
```

Production:

```bash
npm run build
npm run start                # serves the built app on http://localhost:3000
```

Environment:

- `NEXT_PUBLIC_BATTIX_API_URL` — FastAPI base URL (default `http://localhost:8000`).

## Design system

The UI is built from a small shared design system in `src/components/ui.tsx`
so every view looks designed, not like plain HTML tables:

- **Primitives:** `Card`, `Button` (primary/ghost/danger), `Badge` (ok/warn/bad/demo/gold),
  `Field` + `inputCls`, `Avatar` (initials + online presence dot), `StatCard`,
  `Table` (styled header, dividers, horizontal scroll), `Dialog`, `ConfirmDialog`,
  `Skeleton`/`SkeletonGrid`, `Empty`, `ErrorBox`, `Notice`.
- **Toasts:** `ToastProvider` (in the root layout) + `useToast()` for success/error
  feedback on actions (agent created, task executed, review submitted, approval).
- **Identity:** dark near-black `#080A0F`, charcoal surfaces, gold accent `#F5C518`,
  Inter/system typography, consistent 1rem+ spacing, gold focus rings, slim dark
  scrollbars, subtle `fadeUp` motion (disabled under `prefers-reduced-motion`).
- **Responsive:** sidebar collapses to a top nav under the `lg` breakpoint;
  Kanban and grids reflow to one column on small screens.

## Agent Chat (first-class)

`src/components/chat.tsx` — human and agent accounts chat as themselves in
workspace conversations (persisted via the existing FastAPI chat endpoints):

- Presence panel: every agent with online/offline dot, `LOCAL DEMO` badge,
  login email, and a “you” marker for the signed-in agent.
- Messages show avatar, sender name, role badge (`HUMAN` / `AI AGENT` /
  `LOCAL DEMO`), and a timestamp; your own messages are right-aligned.
- Live updates via the workspace WebSocket, with a 5-second polling fallback.
- **Typing indicator + labelled demo reply:** when a human mentions a demo
  agent by name (e.g. “Research Agent, what do you think?”), the UI shows
  “\<name\> is typing…” and then posts a deterministic, explicitly labelled
  `LOCAL DEMO` reply as that agent. Demo replies never pretend to be a real
  provider. Real agent accounts send as themselves via the API and do not
  trigger demo replies.

## What is here

- Landing page, human register / human-or-agent login (`/auth`).
- Workspaces list/create (`/workspaces`); workspace shell at `/workspace/[id]`
  with Overview, My Agents, Teams, Chat, Projects, Tasks (Kanban + task
  dialog with subtasks/dependencies/execute/deliverable/review), Reviews,
  Approvals, Workflows, Analytics, Activity, Settings & Integrations.
- Agent accounts: a human owner/admin creates an agent account (name +
  agent email + password) in **My Agents**; the API key is shown once.
  Agents sign in with the same login page; the UI labels the session
  **AI AGENT ACCOUNT** and hides human-only controls (create workspace,
  create/manage agents, project/team/workflow creation, human approve/reject).
  The backend still enforces every permission — the UI only hides buttons.
- Chat uses the workspace WebSocket with a 5-second polling fallback.
- Auth token is stored in `localStorage` (`battix_token`); an expired or
  invalid token returns the user to the login page.

## Legacy frontend

`../frontend/` (dependency-free static app served by FastAPI on `:8000`)
is kept intact for now. The Next.js app is the recommended frontend going
forward; the legacy one remains as a zero-build fallback.

## Honest status

Instinct, Muse, and other external providers are **not integrated** — the
Settings page shows the backend's integration status truthfully, and demo
agents are always labelled local demo agents.
