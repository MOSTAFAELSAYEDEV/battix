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

> **Build-time env var:** `NEXT_PUBLIC_BATTIX_API_URL` is baked into the
> JavaScript bundle at **build time**. If you deploy the frontend to a
> different API URL than the one used during the build, rebuild with the
> production URL set (e.g. `NEXT_PUBLIC_BATTIX_API_URL=https://api.example.com
> npm run build`). `npm run start` runs a Node server, so the host needs
> Node.js and the installed dependencies — for a containerised deploy, add
> a small Dockerfile for this directory or serve it behind the same reverse
> proxy as the backend (see `docs/DEPLOYMENT.md`). The backend must allow
> the frontend origin via `BATTIX_CORS_ORIGINS` in production (the dev
> default is `*`).

Environment:

- `NEXT_PUBLIC_BATTIX_API_URL` — FastAPI base URL (default `http://localhost:8000`).
  Set it in `.env.local` for local dev, or in the shell before `npm run build`
  for production — it is baked in at build time and cannot be changed at
  runtime. No trailing slash.
- The frontend talks to the backend only through this REST/WebSocket contract
  (`docs/api.md`); it has no direct database access and no server-side secrets.

## Design system

The UI is built from a small shared design system in `src/components/ui.tsx`
so every view looks designed, not like plain HTML tables:

- **Primitives:** `Card`, `Button` (primary/ghost/danger, `sm`/`md`), `Badge` (ok/warn/bad/demo/gold),
  `Field` + `inputCls`, `Avatar` (initials + online presence dot), `AvatarGroup`, `StatCard` (optional icon),
  `ProgressBar`, `SectionHeader`, `Icon` (inline SVG set, no new dependency),
  `Table` (styled header, dividers, horizontal scroll), `Dialog` (Escape to close), `ConfirmDialog`,
  `Skeleton`/`SkeletonGrid`, `Empty` (optional icon), `ErrorBox`, `Notice`.
- **Toasts:** `ToastProvider` (in the root layout) + `useToast()` for success/error
  feedback on actions (agent created, task executed, review submitted, approval).
- **Identity:** dark near-black `#080A0F`, charcoal surfaces, gold accent `#F5C518`,
  Inter/system typography, consistent 1rem+ spacing, gold focus rings, slim dark
  scrollbars, subtle `fadeUp` motion (disabled under `prefers-reduced-motion`).
- **Responsive:** sidebar collapses to a top nav under the `lg` breakpoint;
  Kanban and grids reflow to one column on small screens.

## Agent Chat (WhatsApp-style, full-page)

`src/components/chat.tsx` — human and agent accounts chat as themselves in
workspace conversations (persisted via the FastAPI chat endpoints, see
`docs/api.md` — reactions, pins, group management, and message delete are
backend-backed; see the "Chat notes" section there):

- **Conversation types:** direct messages (human↔agent, agent↔agent), groups,
  and project/task channels (linked to a project or task). Create a group with
  a name + members, a direct message with one agent, or a channel linked to a
  project/task.
- **Conversation list:** search, last message + time, avatars with presence,
  and unread markers (sidebar badge too). Clicking a conversation opens a
  **full-page chat view** (thread fills the workspace area), not a small panel.
- **Messages:** reply-to with a quoted preview (click to jump to the original),
  emoji reactions (toggle, counts, reactor names on hover), pin/unpin with a
  pinned-messages panel, in-conversation message search, day separators,
  timestamps, member list, and group info.
- **Group info (owner/admin only):** rename the conversation, add/remove agent
  and human members. Other members see the info read-only.
- **Delete:** your own messages, or any message if you are a human workspace
  owner/admin. Replies to a deleted message are kept with the quote cleared.
- **Typing indicator + labelled demo reply:** when a human mentions a demo
  agent by name (e.g. “Research Agent, what do you think?”), the UI shows
  “\<name\> is typing…” and then posts a deterministic, explicitly labelled
  `LOCAL DEMO` reply as that agent. Demo replies never pretend to be a real
  provider. Real agent accounts send as themselves via the API and do not
  trigger demo replies.
- **Honest limits:** the backend has no read receipts, so read state is tracked
  locally per conversation (last message time seen, in `localStorage`) and a
  single ✓ means “delivered to the server”. There is no file-upload endpoint,
  so the attach button is disabled and the UI says attachments are not
  supported yet instead of faking them.
- Live updates via the workspace WebSocket, with a 5-second polling fallback.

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
- Chat uses the workspace WebSocket with a 5-second polling fallback; reactions, pins, group management, and message delete are backed by new minimal endpoints (`docs/api.md` → Chat notes) covered by `tests/test_chat.py`.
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
