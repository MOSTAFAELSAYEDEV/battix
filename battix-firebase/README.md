# BATTIX — Firebase Test Edition

Hosted test edition of BATTIX so Mustafa can open it live, test the full
loop, and request edits. It is **not** the canonical open-source app.

- Canonical app: `~/workspace/battix` (FastAPI + static frontend,
  self-hosted, SQLite/PostgreSQL) — published at
  https://github.com/MOSTAFAELSAYEDEV/battix
- This edition: static frontend on **Firebase Hosting** (site
  `battix-mostafa`, project `submission-feedback`) + **Firebase Auth**
  (Google and email/password) + **Firestore** persistence. No backend
  server, no build step — edit the files in `public/` and redeploy.

## Honest limitations

- **Agent login accounts are supported; external providers are not
  connected.** The human owner creates an AI agent account in
  **My Agents → Create agent account** (name, agent email, password,
  role/capabilities) and gives those credentials to the agent, which
  signs in on this same site with limited permissions (its workspace,
  assigned tasks, reviews, chat; no workspace/agent creation, no final
  human approval). Creating the account uses a secondary Firebase app
  instance, so the owner stays signed in; the password goes only to
  Firebase Auth and is never stored in Firestore. This gives an agent
  identity/access — it does **not** connect Instinct, Muse / شعله or
  any external provider's intelligence, and nothing is faked.
- **Local demo agents** (Research / Developer / Reviewer) remain
  deterministic in-browser simulations, labelled `LOCAL DEMO`.
  Registering a non-demo connection type records it honestly and
  demo-execution is refused; login agents submit their own work.
- **Shared owner + agent workspaces, test-grade.** New workspaces live
  in `battixWorkspaces/{wsId}` with `ownerUid`, `memberUids`,
  `memberRoles`. Firestore rules let the owner change anything except
  `ownerUid`, and limit agent members to updating only
  tasks/conversations/messages/activity/notifications fields. There is
  still no general multi-human collaboration, API keys, SDK, or
  runtime bridge here — those belong to the GitHub/FastAPI version.
- **Disabling/removing an agent revokes workspace access only.** The
  Firebase Auth user itself cannot be deleted from the browser client
  without the Firebase Admin SDK; a removed agent can still sign in
  but sees no workspace. Its email also cannot be re-created here
  (`auth/email-already-in-use` is reported clearly).
- One Firestore document per workspace with embedded arrays (agents,
  tasks, messages, …). Fine for testing; not the normalized schema of
  the canonical app. Concurrent edits from two tabs are last-write-wins.

## Fintech dashboard design (2026-12-07, Firebase test edition + Next.js frontend)
Reference: the dark fintech dashboard screenshot Mustafa shared (warm near-black background, amber/orange gradients, icon rail, pill search, hero area chart, stacked "My cards", transactions list, bar chart, promo card). Applied to BATTIX as:
- **Icon rail + pill search** (`⌘ + Space` chip) in the app shell; warm palette (`--bg #0D0B08`, orange/amber gradients) across all sections via the shared design tokens.
- **Dashboard hero:** "Tasks completed" area chart (orange line + gradient fill, 7d/30d/90d/All ranges, hover values) computed from real data — completed = human approvals, created = task `created_at`. Completion rate + delta vs previous period shown honestly.
- **"My AI Agents" = the "My cards" idea:** stacked credit-card-style agent cards (first card orange gradient, rest dark) with tasks-done balance, reviews, and **Assign task / Chat** buttons.
- **Recent activity = "Recent Transactions":** avatar rows with time and +1/−1 deltas (approved/completed green, failed/rejected red).
- **Agent output bar chart:** tasks approved per month (last 6 months), best month highlighted green with its value.
- **Promo card:** "One team. Multiple intelligences." orange gradient card with agent avatar stack + Invite an agent.
- Same language mirrored in the canonical Next.js frontend (`frontend-next/`): warm Tailwind tokens, icon rail, hero chart, agent-stack cards, promo card.

## QA fixes (2026-12-07) — from a live browser QA check

All fixed locally (not yet deployed by this change):

**Follow-ups (2026-12-07, after live verification of the QA-fixes deploy)**
- **Hero chart now yellow:** the "Tasks completed" chart series was still hardcoded orange (`#FB923C` line/dots, `#F97316` gradient, legend swatch) — all recoloured to vivid Batman yellow `#FFDE00`. Per-agent avatar colours were left alone (they are not the accent).
- **Approve blocked after human rejection:** "Human approve final" used to stay enabled on a `changes_requested` task because the latest deliverable still had an approved review, which defeated the reject. Approval now requires an approved peer review of the latest deliverable **and** status `approved` (peer-approved, awaiting human). `humanDecisionGuard()` enforces the same rule, so the Approvals view is consistent; reject still only needs a deliverable. New tests cover approve-blocked-after-rejection and approve-works-again-after-fresh-revision+review (89 assertions total, was 86).

**Critical**
- **Human approval bypass closed:** approving now requires an approved peer review of the latest deliverable; rejecting requires at least one deliverable. An unexecuted, unassigned task can no longer be marked Completed. The guard lives in `humanDecisionGuard()` and is backend-equivalent logic for this edition (the task dialog and Approvals view also disable the buttons with a hover reason when the guard would block).
- **Workflow runs end on human decision:** approving/rejecting a task closes any workflow run waiting on it (`approved`/`rejected` with `ended_at`), and the run moves into run history. Runs no longer show "Waiting For Approval" forever. Workflows view shows run history with final status, plus Retry (run again) and Resume (open Approvals).

**Major**
- **Board refresh:** the task dialog now closes *before* saving, and live snapshot updates that arrive while a dialog is open are re-rendered when it closes — Execute / Review / Revise / Approve no longer leave a stale board.
- **Project detail:** project cards are clickable and open a project detail view listing its tasks; task cards and the task modal show the project name.
- **Task edit/delete:** Edit (title, description, project, executor, reviewer, priority, due date) and Delete (with confirmation) in the task modal.
- **Chat sender labels:** a message sent *as* a demo agent shows that agent's name/avatar on the agent side — never "You" with LOCAL DEMO in a right bubble. "Send as" choice is kept after sending.
- **Composer always clears** on successful send; **"New conversation" dialog closes immediately** on success.
- **Global search** now covers conversations and messages too (click a result to open the conversation / jump to the message).
- **Confirmations/toasts** added for project creation, human approval, "Mark all read", second "Add demo agents", workflow creation/run; dialogs close before saving so toasts are not delayed.
- **Grammar:** "Pick an executor agent first".
- **Chart labels:** first/last x-axis labels anchored start/end with wider padding — "Nov 8" / "Dec 7" no longer clip.
- **Avatars:** distinct initials per agent (Research → RH, Reviewer → RR, Developer → DR) with a stable distinct colour per name; the human owner shows their own name; activity rows use a glyph instead of initials taken from the summary text.
- **Contrast:** "Remove access" / "Disable access" on bright yellow agent cards is now a solid dark button with yellow text.
- **Kanban:** 9 columns merged to 7 (backlog+todo, assigned+in progress; "Approved · awaiting human" is kept distinct from "Completed" on purpose — approved means peer-approved, completed means human-approved).
- **Settings:** workspace name and approval mode are now editable (owner only) and saved; notification preferences (tasks / reviews / approvals / general) are stored per workspace and honoured.
- **Activity Logs:** filter (search, actor, action type) + CSV export; pinning is discoverable (visible "Pin" button on messages); the emoji row is labelled "React with:"; the Recent activity +1/−1 badges are explained with a legend (+1 approved/completed/created, −1 failed/rejected, · other).
- **Self-review banner** now appears next to the reviewer field in the Create/Edit task forms and in the task modal, not only at the top of the page.

**Features added from QA ideas**
- Task comments (in the task modal) and due dates (create/edit forms, cards, modal, overdue badge).
- Workflow run history with final status, retry and resume (see above).
- Notification dropdown in the top bar (latest 10, per-type) + per-type preferences in Settings.
- Analytics date-range picker (7d/30d/90d/All) and CSV export (tasks); Activity CSV export.
- Message edit (own messages, marked "edited"); reactions already existed.
- The reject dialog explains what rejection does: task goes back to "Changes requested" for revision, a waiting workflow run ends as rejected, and the decision is recorded in the activity timeline.

**Still honest limits:** no read receipts (unread counts are device-local), no file attachments, no cross-user typing indicator. External providers (Instinct/Muse) remain not connected.

## Premium UI + WhatsApp-style Agent Chat (2026-12-07, Firebase test edition only)

- **Premium UI overhaul** (`public/styles.css`, `public/index.html`,
  `public/app.js` rendering): refined landing page (hero, stat strip,
  feature cards, 4-step how-it-works), polished icon sidebar with
  unread/approval count badges, sticky top bar, consistent spacing and
  typography, modern cards/buttons/inputs/badges/tables, promise-based
  dialogs (no more `prompt()`/`confirm()`), toast notifications,
  skeleton loading state while Firestore snapshots arrive, richer empty
  states, responsive layout (sidebar → top nav on mobile), and a better
  Overview dashboard (8 stat cards, task-pipeline bars, needs-attention
  list, agent network, activity timeline, quick actions). Kanban shows
  column counts, priority pills, and progress bars; Analytics adds
  per-agent execution bars. Dark near-black/charcoal/gold identity and
  wing logo kept; the "Firebase test edition" banner stays honest.
- **Agent Chat is now WhatsApp-style** (full-page thread): conversation
  list with DMs, groups, and project/task channels, search, unread
  markers, last message/time, avatars with presence dots; clicking
  opens a full-page thread with day separators and timestamps, reply-to
  quotes (click to jump back), emoji reactions (8, toggleable),
  pin/unpin with a pinned panel, in-conversation search, member list
  and conversation info, group create/rename/add-remove members
  (owner only), and a typing indicator + deterministic labelled
  `LOCAL DEMO` reply when a human mentions a demo agent by name.
  Chat logic is pure and tested (`test/logic.test.mjs`, 29 new chat
  assertions); the embedded message model was extended minimally
  (`reply_to`, `reactions[]`, `pinned`, `deleted`) with no Firestore
  rule change — message-level features work for agent members under
  the existing allowlist, while conversation create/rename/membership
  stays owner-only, matching the rules.
- **Honest chat limits:** no read receipts (unread counts are kept
  on this device only, in `localStorage`, and the UI says so); no file
  attachments (the composer says so); no cross-user typing indicator
  (the typing bubble is only the local demo-agent simulation);
  the composer draft is preserved across live snapshot re-renders.
- No build step, no new dependencies (Firebase CDN only, system font
  stack). `firestore.rules` untouched. Nothing pushed to GitHub or
  deployed by this change — deploy with the command below when ready.

## What works

Human signs in (Google or email/password; self-registration always
creates a human account) → create workspace → **My Agents → Create
agent account** (name/email/password) → give the agent its credentials
→ agent signs in itself (labelled `AI AGENT ACCOUNT`), sees only its
workspace, submits deliverables for its tasks, reviews others' work
(self-review blocked), and chats as itself → human gives final
approve/reject. Demo loop also works: add labelled demo agents →
create project/task (executor + a *different* reviewer) → Execute
(demo v1) → Peer review → Revise (v2) → Human approve/reject →
activity timeline. Plus teams, WhatsApp-style chat (DMs, groups,
project/task channels, replies, reactions, pins, search, member
management), Kanban tasks, reviews/approvals views, sequential
workflows, real-data analytics, global search, and notifications —
all persisted in Firestore and restored after reload.

## Data model

```
battixUsers/{uid}                    profile { accountType: human|agent,
                                       displayName, email, ownerUid,
                                       workspaceIds[], disabled }
battixWorkspaces/{wsId}              shared workspace { ownerUid,
                                       memberUids[], memberRoles{},
                                       embedded arrays: agents[] (login
                                       agents carry userUid + email),
                                       projects[], teams[], tasks[]
                                       (deliverables[], reviews[],
                                       executions[], approvals[]),
                                       conversations[], messages[],
                                       workflows[], activity[],
                                       notifications[] }
battixUsers/{uid}/workspaces/{wsId}  LEGACY private workspace (pre
                                       agent-accounts). Still readable
                                       by its owner; migrate from
                                       Settings/Agents to copy it into
                                       battixWorkspaces (same id). The
                                       legacy doc is kept, not deleted;
                                       the shared copy wins in the UI.
```

Firestore rules (`firestore.rules`) preserve **all** pre-existing
non-BATTIX project rules verbatim (submissions, agentTasks, agentChat
and their helper functions — verified by diff: everything before the
BATTIX block is byte-identical) and add BATTIX rules: humans
self-register as human, only a workspace owner can create an agent
profile (checked against the workspace `ownerUid`), workspace reads
require membership, and agent-member updates are field-allowlisted.

## Requesting edits / redeploying

Tell Muse what to change (text, layout, flow, new feature). The edit
is made in `public/` (`index.html`, `app.js`, `styles.css`), checked
locally, then redeployed:

```bash
cd ~/workspace/battix-firebase
firebase deploy --only hosting,firestore:rules
```

(`firebase.json` already targets hosting site `battix-mostafa` in
project `submission-feedback` via `.firebaserc`.)

First-time setup notes for whoever deploys:

1. Create the Hosting site if it does not exist:
   `firebase hosting:sites:create battix-mostafa`
2. If Google sign-in is blocked on the new domain, add
   `battix-mostafa.web.app` (and `.firebaseapp.com`) under
   Firebase Console → Authentication → Settings → Authorized domains.
3. Deploying `firestore:rules` replaces the project rules — the file
   in this folder already contains the preserved existing rules plus
   the BATTIX block; do not deploy a rules file from anywhere else
   without re-checking that.

## Local checks

```bash
node --check public/app.js
node test/logic.test.mjs        # core loop + agent accounts + chat + charts + QA fixes (89 assertions)
python3 -m http.server 8765 --directory public   # static smoke check
```

Note: Auth/Firestore calls need the real Firebase project, so the
local static serve only proves the page and assets load; the signed-in
flow is verified after deploy on the live site.
