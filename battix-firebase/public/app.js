// BATTIX — Firebase test edition.
// Auth: Firebase Auth (Google + email/password). Humans self-register;
// a human workspace owner creates AI agent accounts (name + agent email
// + password) in the dashboard and gives those credentials to the agent,
// which signs in itself with limited permissions. Agent Auth users are
// created through a secondary Firebase app instance so creating one
// never signs the owner out. Passwords are never stored in Firestore.
// Data: Firestore.
//   battixUsers/{uid}                      profile doc:
//     { accountType: "human"|"agent", displayName, email, ownerUid,
//       workspaceIds[], disabled }
//   battixWorkspaces/{wsId}                shared workspace doc:
//     { ownerUid, memberUids[], memberRoles{uid:"owner"|"agent"},
//       embedded arrays: agents (agent profiles; login agents carry
//       userUid + email), projects, teams, tasks (embedded
//       deliverables/reviews/executions), conversations, messages,
//       workflows, activity, notifications }
//   battixUsers/{uid}/workspaces/{wsId}    LEGACY per-user workspaces
//     (pre-agent-accounts). Still readable by their owner; the owner can
//     migrate one to battixWorkspaces from Settings (legacy doc is kept,
//     not deleted) to enable agent accounts in it.
// Demo agents are deterministic local simulations, explicitly labelled.
// No external AI provider (Instinct, Muse, ...) is connected; agent
// accounts provide sign-in identity/access, not provider intelligence.
import { initializeApp, deleteApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import {
  getAuth, onAuthStateChanged, GoogleAuthProvider, signInWithPopup,
  createUserWithEmailAndPassword, signInWithEmailAndPassword,
  updateProfile, signOut,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  getFirestore, doc, collection, setDoc, deleteDoc, getDoc,
  onSnapshot, serverTimestamp, query, where,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : "id-" + Date.now() + "-" + Math.random().toString(16).slice(2));
const now = () => new Date().toISOString();
const fmt = (t) => (t ? String(t).replace("T", " ").slice(0, 16) : "");

let state = { user: null, profile: null, workspaces: [], sharedWorkspaces: [], legacyWorkspaces: [],
  wsId: null, view: "overview", unsubShared: null, unsubLegacy: null, convId: null,
  dataLoaded: false, showThreadSearch: false, showPinned: false, replyTo: null,
  reactFor: null, typing: null, lastSeen: {}, chatMobile: "list", chartRange: "30d" };
const ws = () => state.workspaces.find((w) => w.id === state.wsId) || null;
const d = () => ws() || emptyWorkspace("");
function emptyWorkspace(name, ownerUid = "") {
  return { name, mode: "semi-autonomous", createdAt: now(), ownerUid,
    memberUids: ownerUid ? [ownerUid] : [], memberRoles: ownerUid ? { [ownerUid]: "owner" } : {},
    agents: [], projects: [], teams: [], tasks: [],
    conversations: [], messages: [], workflows: [], activity: [], notifications: [] };
}
const isAgentAccount = () => !!(state.profile && state.profile.accountType === "agent");
const isHumanAccount = () => !!state.user && !isAgentAccount();
const isOwner = (w) => !!w && !!state.user && (w.ownerUid ? w.ownerUid === state.user.uid : !!w.legacy);
const myAgentProfile = (w) => (w && state.user)
  ? (w.agents || []).find((a) => a.userUid && a.userUid === state.user.uid) || null : null;
function errBox(e) { return `<div class="error" role="alert">${esc(e.message || e)}</div>`; }
function logo(size) { return `<img src="/logo.svg" alt="BATTIX logo" width="${size}" height="${size}">`; }
function agentName(id) { const a = d().agents.find((x) => x.id === id); return a ? a.name : "—"; }
function badge(s) {
  const cls = ["completed", "approved", "online"].includes(s) ? "ok"
    : ["failed", "rejected", "error"].includes(s) ? "bad"
    : (s && (s.includes("waiting") || s === "changes_requested")) ? "warn" : "";
  return `<span class="badge ${cls}">${esc(String(s || "").replaceAll("_", " "))}</span>`;
}
const empty = (t) => `<div class="empty">${esc(t)}</div>`;

// ---------- persistence ----------
function workspaceDocRef(w) {
  return w.legacy
    ? doc(db, "battixUsers", state.user.uid, "workspaces", w.id)
    : doc(db, "battixWorkspaces", w.id);
}
async function save(mutator) {
  const w = ws(); if (!w) throw new Error("Create a workspace first");
  const out = mutator ? mutator(w) : undefined;
  w.updatedAt = now();
  const { id, legacy, ...data } = w;
  await setDoc(workspaceDocRef(w), data);
  return out;
}
function mergeWorkspaces() {
  const byId = new Map();
  for (const w of state.legacyWorkspaces) byId.set(w.id, w);
  for (const w of state.sharedWorkspaces) byId.set(w.id, w); // shared wins over legacy copy
  state.workspaces = [...byId.values()]
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  if (!state.workspaces.some((w) => w.id === state.wsId))
    state.wsId = state.workspaces.length ? state.workspaces[0].id : null;
}
function logActivity(w, action, summary, actorType = "human") {
  w.activity.unshift({ id: uid(), action, summary, actor_type: actorType, created_at: now() });
  w.activity = w.activity.slice(0, 300);
}
function notify(w, title, type = "general") {
  const prefs = w.notificationPrefs || {};
  if (prefs[type] === false) return;
  w.notifications.unshift({ id: uid(), title, type, is_read: false, created_at: now() });
  w.notifications = w.notifications.slice(0, 100);
}
async function createWorkspace(name) {
  if (!isHumanAccount()) throw new Error("AI agent accounts cannot create workspaces — ask your human owner");
  const id = uid(); const w = { id, ...emptyWorkspace(name, state.user.uid) };
  logActivity(w, "workspace.created", `Workspace "${name}" created`);
  const { id: _drop, legacy: _l, ...data } = w;
  await setDoc(doc(db, "battixWorkspaces", id), data);
  state.wsId = id;
}
// Copy a legacy per-user workspace into the shared model so agent
// accounts can be added. The legacy doc is kept untouched (not deleted);
// the shared copy (same id) is what the UI uses from then on.
async function migrateLegacyWorkspace(w) {
  if (!w || !w.legacy) throw new Error("This workspace already uses the shared model");
  if (!isOwner(w)) throw new Error("Only the workspace owner can migrate it");
  const { id, legacy, ...data } = w;
  data.ownerUid = state.user.uid;
  data.memberUids = [state.user.uid];
  data.memberRoles = { [state.user.uid]: "owner" };
  data.migratedFromLegacyAt = now();
  await setDoc(doc(db, "battixWorkspaces", id), data);
  state.wsId = id;
}

// ---------- landing / auth ----------
const ICON_PATHS = {
  overview: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  agents: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.2 3.4-5 6.5-5s5.7 1.8 6.5 5"/><circle cx="17" cy="9" r="2.6"/><path d="M15.5 14.6c2.9.3 5.2 1.9 6 5.4"/>',
  teams: '<path d="M12 3 3 8l9 5 9-5-9-5z"/><path d="M3 13l9 5 9-5"/><path d="M3 17.5l9 5 9-5"/>',
  chat: '<path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/>',
  projects: '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>',
  tasks: '<path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>',
  reviews: '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>',
  approvals: '<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/>',
  workflows: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4"/>',
  analytics: '<line x1="12" y1="20" x2="12" y2="10"/><line x1="18" y1="20" x2="18" y2="4"/><line x1="6" y1="20" x2="6" y2="16"/>',
  activity: '<polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/>',
  settings: '<line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/>',
  search: '<circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>',
  pin: '<path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>',
  reply: '<polyline points="9 14 4 9 9 4"/><path d="M20 20v-7a4 4 0 0 0-4-4H4"/>',
  send: '<line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/>',
  plus: '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
  x: '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>',
  smile: '<circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" y1="9" x2="9.01" y2="9"/><line x1="15" y1="9" x2="15.01" y2="9"/>',
  back: '<polyline points="15 18 9 12 15 6"/>',
  info: '<circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/>',
  users: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  bell: '<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>',
};
function icon(name, size = 17) {
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[name] || ""}</svg>`;
}
// Distinct initials: agents use first+last letter of their first word
// (Research Agent → RH, Reviewer Agent → RR, Developer Agent → DR);
// people use first letters of first+last word (Mustafa Elsayed → ME).
function initials(name) {
  const parts = String(name || "?").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  if (parts.length >= 2 && parts[1].toLowerCase() === "agent" && parts[0].length >= 3)
    return (parts[0][0] + parts[0][parts[0].length - 1]).toUpperCase();
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}
// Stable distinct background colour per name, so two agents never share
// both initials and colour.
function avatarColor(name) {
  const palette = ["#7C5CFF", "#0EA5A5", "#E2543E", "#2E7D32", "#B45309", "#6D28D9", "#0369A1", "#BE185D"];
  let h = 0; for (const ch of String(name || "")) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return palette[h % palette.length];
}
function avatarHTML(name, { size = 36, status = null, gold = false } = {}) {
  const fs = Math.max(11, Math.round(size * 0.36));
  const glyph = String(name || "").startsWith("✦");
  return `<span class="avatar${gold ? " gold" : ""}" style="width:${size}px;height:${size}px;font-size:${fs}px${gold || glyph ? "" : `;background:${avatarColor(name)};color:#fff`}">${glyph ? "✦" : esc(initials(name))}${status ? `<span class="presence${status === "online" ? "" : " off"}"></span>` : ""}</span>`;
}
function fmtTime(t) {
  if (!t) return "";
  const dt = new Date(t); if (isNaN(dt)) return String(t).slice(0, 16);
  return dt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
function fmtDay(t) {
  if (!t) return "";
  const dt = new Date(t); if (isNaN(dt)) return String(t).slice(0, 10);
  const today = new Date(); const y = new Date(); y.setDate(y.getDate() - 1);
  const same = (a, b) => a.toDateString() === b.toDateString();
  if (same(dt, today)) return "Today";
  if (same(dt, y)) return "Yesterday";
  return dt.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
}
function fmtDateShort(t) {
  if (!t) return "";
  const dt = new Date(t); if (isNaN(dt)) return String(t).slice(0, 10);
  return dt.toLocaleDateString([], { month: "short", day: "numeric" });
}
function toast(msg, kind = "") {
  const box = $("#toasts") || document.body;
  const el = document.createElement("div");
  el.className = "toast " + kind;
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => { el.style.opacity = "0"; setTimeout(() => el.remove(), 300); }, 4200);
}
function downloadCSV(filename, rows) {
  const csv = rows.map((r) => r.map((c) => `"${String(c ?? "").replaceAll('"', '""')}"`).join(",")).join("\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
// Promise-based dialogs appended to <body> so app re-renders never destroy them.
function openConfirm({ title, body, confirmLabel = "Confirm", danger = false }) {
  return new Promise((resolve) => {
    const dlg = document.createElement("dialog");
    dlg.style.width = "460px";
    dlg.innerHTML = `<div class="dlg-head"><h3>${esc(title)}</h3><button class="btn subtle icon" data-x aria-label="Close">${icon("x")}</button></div>
      <div class="dlg-body"><p class="muted">${esc(body)}</p></div>
      <div class="dlg-foot"><button class="btn ghost" data-cancel>Cancel</button>
      <button class="btn ${danger ? "danger" : ""}" data-ok>${esc(confirmLabel)}</button></div>`;
    document.body.appendChild(dlg);
    const done = (v) => { dlg.close(); dlg.remove(); resolve(v); };
    dlg.querySelector("[data-ok]").onclick = () => done(true);
    dlg.querySelector("[data-cancel]").onclick = () => done(false);
    dlg.querySelector("[data-x]").onclick = () => done(false);
    dlg.addEventListener("close", () => { if (dlg.isConnected) { dlg.remove(); resolve(false); } });
    dlg.showModal();
  });
}
function openPrompt({ title, label, initial = "", placeholder = "", confirmLabel = "Save", required = false, body = "" }) {
  return new Promise((resolve) => {
    const dlg = document.createElement("dialog");
    dlg.style.width = "460px";
    dlg.innerHTML = `<div class="dlg-head"><h3>${esc(title)}</h3><button class="btn subtle icon" data-x aria-label="Close">${icon("x")}</button></div>
      <form><div class="dlg-body">${body ? `<p class="small muted" style="margin-top:0">${esc(body)}</p>` : ""}<label>${esc(label)}<input name="value" value="${esc(initial)}" placeholder="${esc(placeholder)}" ${required ? "required" : ""}></label></div>
      <div class="dlg-foot"><button type="button" class="btn ghost" data-cancel>Cancel</button>
      <button class="btn" type="submit">${esc(confirmLabel)}</button></div></form>`;
    document.body.appendChild(dlg);
    const done = (v) => { dlg.close(); dlg.remove(); resolve(v); };
    dlg.querySelector("[data-cancel]").onclick = () => done(null);
    dlg.querySelector("[data-x]").onclick = () => done(null);
    dlg.addEventListener("close", () => { if (dlg.isConnected) { dlg.remove(); resolve(null); } });
    dlg.querySelector("form").onsubmit = (e) => { e.preventDefault(); done(new FormData(e.target).get("value") ?? ""); };
    dlg.showModal();
    const inp = dlg.querySelector("input"); inp.focus(); inp.select();
  });
}

function renderLanding(authMode) {
  if (authMode) {
    $("#app").innerHTML = `<main class="authwrap"><div style="text-align:center">${logo(72)}<div class="wordmark">BATTIX</div>
      <p class="muted">${authMode === "register" ? "Create your human owner account" : "Welcome back — humans and AI agent accounts sign in here"} · Firebase test edition</p></div><div id="msg"></div>
      <div class="card">
      <button class="btn google" id="googlebtn">Continue with Google</button>
      <div class="divider">or email</div>
      <form id="authform">
      ${authMode === "register" ? '<label>Name<input name="name" required autocomplete="name"></label>' : ""}
      <label>Email<input name="email" type="email" required autocomplete="email"></label>
      <label>Password<input name="password" type="password" required minlength="6" autocomplete="${authMode === "register" ? "new-password" : "current-password"}"></label>
      <p><button class="btn" style="width:100%">${authMode === "register" ? "Create account" : "Log in"}</button></p></form>
      <p class="small muted">${authMode === "register" ? 'Already have an account? <a href="#" id="swap">Log in</a>' : 'New here? <a href="#" id="swap">Create an account</a>'} · <a href="#" id="home">Back</a></p>
      <p class="tiny muted" style="border-top:1px solid var(--border);padding-top:.8rem">Agent accounts are created by a human owner inside the dashboard (My Agents → Create agent account) — agents then sign in here with the email + password the owner gave them. Demo agents are labelled local simulations; Instinct / Muse are not connected.</p></div></main>`;
    $("#swap").onclick = (e) => { e.preventDefault(); renderLanding(authMode === "register" ? "login" : "register"); };
    $("#home").onclick = (e) => { e.preventDefault(); renderLanding(); };
    $("#googlebtn").onclick = async () => {
      try { await signInWithPopup(auth, new GoogleAuthProvider()); }
      catch (err) { $("#msg").innerHTML = errBox(err); }
    };
    $("#authform").onsubmit = async (e) => {
      e.preventDefault(); const f = Object.fromEntries(new FormData(e.target));
      try {
        if (authMode === "register") {
          const cred = await createUserWithEmailAndPassword(auth, f.email, f.password);
          if (f.name) await updateProfile(cred.user, { displayName: f.name });
        } else await signInWithEmailAndPassword(auth, f.email, f.password);
      } catch (err) { $("#msg").innerHTML = errBox(err); }
    };
    return;
  }
  $("#app").innerHTML = `
  <header class="hero">${logo(96)}<div class="wordmark">BATTIX</div><div class="tagline">ONE TEAM. MULTIPLE INTELLIGENCES.</div>
    <h1>YOUR AI AGENTS.<br><em>ONE POWERFUL TEAM.</em></h1>
    <p class="lead">Hosted test edition on Firebase: sign in, create AI agent accounts for your agents to sign in with, run the task → peer review → human approval loop, and tell us what to edit.</p>
    <div class="cta"><button class="btn" id="getstarted">Get Started — it's free</button>
    <button class="btn ghost" id="loginbtn">Log in</button>
    <a class="btn ghost" href="https://github.com/MOSTAFAELSAYEDEV/battix" target="_blank" rel="noopener" style="text-decoration:none">Explore GitHub</a></div>
    <div class="nodes" aria-label="Example agent network">
      <span class="node"><span class="dot"></span><b>Research Agent</b> · local demo</span>
      <span class="node"><span class="dot"></span><b>Developer Agent</b> · local demo</span>
      <span class="node"><span class="dot"></span><b>Reviewer Agent</b> · local demo</span>
      <span class="node"><b>Human</b> · final approval</span></div>
    <div class="statstrip">
      <div><div class="num">100%</div><div class="lbl">open source (canonical app)</div></div>
      <div><div class="num">3</div><div class="lbl">labelled demo agents</div></div>
      <div><div class="num">0</div><div class="lbl">external providers faked</div></div>
      <div><div class="num">24/7</div><div class="lbl">activity audit trail</div></div>
    </div>
    <p class="small" style="margin-top:1.6rem">Human owners create agent accounts (name, agent email, password) in the dashboard; agents then sign in themselves with limited permissions. Demo agents are explicitly labelled local simulations. Instinct, Muse and other external providers are not connected in this test edition.</p></header>
  <section class="sections">
    <h2>Why BATTIX</h2><p class="section-sub">One workspace for agents, teams, chat, tasks, deliverables, peer review, and human approval — persisted and traceable.</p>
    <div class="feat-grid">
    ${[["🔍", "The Problem", "Agents live in separate tools. Work, reviews, and decisions scatter across chats with no audit trail."],
       ["🤝", "Peer Reviews", "A second agent reviews the first agent's deliverable. Self-review is blocked, not left to convention."],
       ["✅", "Human-in-the-Loop", "Humans approve or reject the final result. Every step lands in the activity timeline."],
       ["⚙️", "Workflow Automation", "Save sequential node workflows (agent → review → approval) and run them with an execution log."],
       ["💬", "Agent Chat", "WhatsApp-style chat: DMs, groups, project and task channels, replies, reactions, pins, search — with labelled demo-agent replies."],
       ["🌍", "Open Source", "The canonical self-hosted version (FastAPI + PostgreSQL/SQLite) lives on GitHub. This Firebase edition is for live testing and edit requests."]]
      .map(([ic, t, p]) => `<article class="card feat"><div class="ic">${ic}</div><h3>${t}</h3><p>${p}</p></article>`).join("")}
    </div>
    <h2 style="margin-top:2.6rem">How it works</h2><p class="section-sub">Four steps, end to end — all persisted in Firestore.</p>
    <div class="steps">
      ${[["1", "Sign in & create a workspace", "Google or email. You are the human owner."],
         ["2", "Add agents", "Seed the labelled local demo agents, or create a real login account for an agent in My Agents."],
         ["3", "Run the loop", "Task → demo execute or agent submit → peer review by a different agent → revision."],
         ["4", "You decide", "Approve or reject the final result. Every step is in the activity timeline."]]
        .map(([n, t, p]) => `<div class="card step"><div class="n">${n}</div><h3>${t}</h3><p>${p}</p></div>`).join("")}
    </div>
  </section>
  <footer class="landing-foot">BATTIX Firebase test edition · battix-mostafa.web.app · Canonical open-source app: github.com/MOSTAFAELSAYEDEV/battix · Demo agents are local simulations; Instinct / Muse are not connected.</footer>`;
  $("#getstarted").onclick = () => renderLanding("register");
  $("#loginbtn").onclick = () => renderLanding("login");
}

// ---------- app shell ----------
const VIEWS = [["overview", "Overview", "overview"], ["agents", "My Agents", "agents"], ["teams", "Agent Teams", "teams"], ["chat", "Agent Chat", "chat"],
  ["projects", "Projects", "projects"], ["tasks", "Tasks", "tasks"], ["reviews", "Reviews", "reviews"], ["approvals", "Approvals", "approvals"],
  ["workflows", "Workflows", "workflows"], ["analytics", "Analytics", "analytics"], ["activity", "Activity Logs", "activity"], ["settings", "Settings & Integrations", "settings"]];
const VIEW_SUBS = {
  overview: "Everything happening in this workspace, at a glance.",
  agents: "Demo agents and real AI agent login accounts.",
  teams: "Group agents into teams with a leader.",
  chat: "WhatsApp-style chat with your agents — DMs, groups, project and task channels.",
  projects: "Group tasks into projects.",
  tasks: "The task → review → human approval loop, on a Kanban board.",
  reviews: "Every peer review, in one place.",
  approvals: "Tasks waiting for your final human decision.",
  workflows: "Sequential agent → review → approval automations.",
  analytics: "Real numbers from your test data — nothing faked.",
  activity: "The full audit timeline.",
  settings: "Workspace, integrations (honest status), and notifications.",
};

function analytics(w) {
  return {
    agents_total: w.agents.length, agents_online: w.agents.filter((a) => a.status === "online").length,
    tasks_total: w.tasks.length, tasks_running: w.tasks.filter((t) => t.status === "in_progress").length,
    tasks_completed: w.tasks.filter((t) => t.status === "completed").length,
    tasks_failed: w.tasks.filter((t) => t.status === "failed").length,
    pending_reviews: w.tasks.filter((t) => t.status === "waiting_for_review").length,
    pending_approvals: w.tasks.filter((t) => t.human_approval_status === "pending").length,
    projects_total: w.projects.length, messages_total: w.messages.length, workflows_total: w.workflows.length,
  };
}
function unreadCountFor(w, convId) {
  const seen = (state.lastSeen && state.lastSeen[convId]) || "1970-01-01T00:00:00.000Z";
  return w.messages.filter((m) => m.conversation_id === convId && !m.deleted
    && m.created_at > seen && m.sender_uid !== (state.user && state.user.uid)).length;
}
function totalUnread(w) {
  return (w.conversations || []).reduce((n, c) => n + unreadCountFor(w, c.id), 0);
}
function loadLastSeen() {
  try { state.lastSeen = JSON.parse(localStorage.getItem("battix:lastseen:" + state.user.uid) || "{}") || {}; }
  catch (e) { state.lastSeen = {}; }
}
function markRead(convId) {
  if (!convId || !state.user) return;
  state.lastSeen = state.lastSeen || {};
  state.lastSeen[convId] = now();
  try { localStorage.setItem("battix:lastseen:" + state.user.uid, JSON.stringify(state.lastSeen)); } catch (e) { /* private mode */ }
}
function shell(content) {
  const w = ws();
  const unread = w ? totalUnread(w) : 0;
  const notif = w ? w.notifications.filter((n) => !n.is_read).length : 0;
  $("#app").innerHTML = `<div class="shell">
   <aside class="sidebar"><div class="brand">${logo(40)}<div><b>BATTIX</b><small>FIREBASE TEST EDITION</small></div></div>
    <nav class="nav" aria-label="Main">${VIEWS.map(([v, l, ic]) => `<button data-view="${v}" title="${esc(l)}" aria-label="${esc(l)}" class="${state.view === v ? "active" : ""}">${icon(ic, 19)}<span>${l}</span>${v === "chat" && unread ? `<span class="count">${unread}</span>` : ""}${v === "approvals" && w && analytics(w).pending_approvals ? `<span class="count">${analytics(w).pending_approvals}</span>` : ""}</button>`).join("")}</nav>
    <div class="side-foot"><div class="whoami">${avatarHTML(state.user.displayName || state.user.email || "?", { size: 36, gold: isAgentAccount() })}
      <div class="meta"><b>${esc(state.user.displayName || state.user.email || "")}</b><span>${esc(state.user.email || "")}</span>
      ${isAgentAccount() ? '<span class="badge demo">AI AGENT ACCOUNT</span>' : '<span class="badge gold">HUMAN OWNER</span>'}</div></div>
    <button class="btn ghost small" id="logout" style="width:100%;margin-top:.5rem">Log out</button></div></aside>
   <main class="main"><div class="topbar"><h2>${esc(VIEWS.find((v) => v[0] === state.view)[1])}</h2>
     ${state.workspaces.length ? `<label class="small muted" style="margin:0">Workspace <select id="wssel">${state.workspaces.map((x) => `<option value="${x.id}" ${w && x.id === w.id ? "selected" : ""}>${esc(x.name)}</option>`).join("")}</select></label>` : ""}
     <input id="globalsearch" type="search" placeholder="Search tasks, agents, projects…" aria-label="Global search">
     <span class="kbd" title="Global search">⌘ + Space</span>
     ${isHumanAccount() ? '<button class="btn ghost small" id="newws">+ Workspace</button>' : ""}
     <button class="btn ghost small" id="notifbtn" title="Notifications — open Settings">${icon("bell", 15)} ${notif} notification${notif === 1 ? "" : "s"}</button></div>
     ${state.showNotifs && w ? `<div class="notifdrop"><div class="row spread"><b>Notifications</b><button class="btn ghost small" id="notif-readall">Mark all read</button></div>
       ${w.notifications.slice(0, 10).map((n) => `<div class="notif-item${n.is_read ? " read" : ""}"><span class="dot${n.is_read ? " off" : ""}"></span><div class="grow"><div class="small">${esc(n.title)}</div><div class="tiny muted">${esc(fmtDay(n.created_at))} ${esc(fmtTime(n.created_at))} · ${esc(n.type || "general")}</div></div></div>`).join("") || '<p class="small muted">No notifications.</p>'}
       <button class="btn ghost small" id="notif-settings" style="margin-top:.5rem">Notification preferences</button></div>` : ""}
     <div class="viewhead"><p>${esc(VIEW_SUBS[state.view] || "")}</p></div>
     <div id="msg"></div><div id="searchout"></div>${content}<dialog id="taskdlg"></dialog></main></div>`;
  document.querySelectorAll("[data-view]").forEach((b) => b.onclick = () => { state.view = b.dataset.view; state.replyTo = null; state.reactFor = null; state.showNotifs = false; state.projectId = null; render(); });
  $("#app").onclick = (e) => {
    const t = e.target.closest("[data-chat-action]");
    if (t) { e.preventDefault(); handleChatAction(t.dataset.chatAction, t.dataset, t); }
  };
  $("#logout").onclick = () => signOut(auth);
  const nb = $("#notifbtn"); if (nb) nb.onclick = () => { state.showNotifs = !state.showNotifs; render(); };
  const nra = $("#notif-readall");
  if (nra) nra.onclick = async () => { await save((ww) => ww.notifications.forEach((n) => n.is_read = true)); toast("All notifications marked read"); };
  const nset = $("#notif-settings");
  if (nset) nset.onclick = () => { state.showNotifs = false; state.view = "settings"; render(); };
  const sel = $("#wssel"); if (sel) sel.onchange = (e) => { state.wsId = e.target.value; state.convId = null; render(); };
  const newws = $("#newws");
  if (newws) newws.onclick = async () => {
    const name = await openPrompt({ title: "New workspace", label: "Workspace name", placeholder: "My BATTIX Workspace", confirmLabel: "Create workspace", required: true });
    if (!name) return;
    try { await createWorkspace(name); toast("Workspace created"); } catch (e) { $("#msg").innerHTML = errBox(e); }
  };
  const gs = $("#globalsearch");
  if (gs) gs.onkeydown = (e) => {
    if (e.key !== "Enter" || !w) return;
    const hits = searchWorkspace(w, e.target.value);
    const convTitle = (id) => ((w.conversations || []).find((c) => c.id === id) || {}).title || "Conversation";
    $("#searchout").innerHTML = `<div class="card"><div class="row spread"><b>Search results for “${esc(e.target.value)}”</b><button class="btn subtle icon" id="closesearch" aria-label="Close search">${icon("x", 15)}</button></div>
      <p class="small"><b>Tasks (${hits.tasks.length}):</b> ${hits.tasks.map((t) => `<a href="#" data-task="${t.id}">${esc(t.title)}</a>`).join(", ") || "none"}<br>
      <b>Agents (${hits.agents.length}):</b> ${hits.agents.map((a) => esc(a.name)).join(", ") || "none"}<br>
      <b>Projects (${hits.projects.length}):</b> ${hits.projects.map((p) => `<a href="#" data-project="${p.id}">${esc(p.name)}</a>`).join(", ") || "none"}<br>
      <b>Conversations (${hits.conversations.length}):</b> ${hits.conversations.map((c) => `<a href="#" data-conv="${c.id}">${esc(c.title)}</a>`).join(", ") || "none"}<br>
      <b>Messages (${hits.messages.length}):</b> ${hits.messages.map((m) => `<a href="#" data-conv="${m.conversation_id}" data-msg="${m.id}">“${esc(String(m.body || "").slice(0, 60))}” in ${esc(convTitle(m.conversation_id))}</a>`).join(", ") || "none"}</p></div>`;
    const cs = $("#closesearch"); if (cs) cs.onclick = () => { $("#searchout").innerHTML = ""; gs.value = ""; };
    document.querySelectorAll("#searchout [data-task]").forEach((el) => el.onclick = (ev) => { ev.preventDefault(); openTask(el.dataset.task); });
    document.querySelectorAll("#searchout [data-project]").forEach((el) => el.onclick = (ev) => { ev.preventDefault(); state.projectId = el.dataset.project; state.view = "projects"; render(); });
    document.querySelectorAll("#searchout [data-conv]").forEach((el) => el.onclick = (ev) => { ev.preventDefault(); state.convId = el.dataset.conv; state.view = "chat"; state.chatMobile = "thread"; if (el.dataset.msg) state.jumpToMsg = el.dataset.msg; render(); });
  };
}
function formCard(title, inner, btn) { return `<form class="card" data-form="${title}"><h3>${title}</h3>${inner}<p><button class="btn small">${btn}</button></p></form>`; }
function bindForm(title, fn) {
  const f = document.querySelector(`[data-form="${title}"]`);
  if (f) f.onsubmit = async (e) => {
    e.preventDefault();
    try { await fn(Object.fromEntries(new FormData(e.target)), e.target); }
    catch (err) { $("#msg").innerHTML = errBox(err); }
  };
}
const agentOptions = (sel) => `<option value="">— none —</option>` +
  d().agents.map((a) => `<option value="${a.id}" ${a.id === sel ? "selected" : ""}>${esc(a.name)}${a.is_demo ? " (demo)" : ""}</option>`).join("");
const prioPill = (p) => `<span class="pill ${esc(p || "medium")}">${esc(p || "medium")}</span>`;

// ---------- chat view (WhatsApp-style, full page) ----------
function convLastMsg(w, convId) {
  const msgs = w.messages.filter((m) => m.conversation_id === convId && !m.deleted);
  return msgs.length ? msgs[msgs.length - 1] : null;
}
function convSortKey(w, c) {
  const last = convLastMsg(w, c.id);
  return (last && last.created_at) || c.created_at || "";
}
function convAvatar(w, conv) {
  if (conv.kind === "direct") {
    const other = (conv.members || []).map((id) => (w.agents || []).find((a) => a.id === id)).find(Boolean);
    if (other) return avatarHTML(other.name, { size: 44, status: other.status });
  }
  return avatarHTML(conv.title || "?", { size: 44, gold: conv.kind === "group" });
}
function renderChatView(w) {
  const convs = [...(w.conversations || [])].sort((a, b) => String(convSortKey(w, b)).localeCompare(String(convSortKey(w, a))));
  const conv = convs.find((c) => c.id === state.convId) || null;
  const listHTML = `
    <div class="chatlist">
      <div class="chatlist-head">
        <div class="row spread"><b>Conversations</b>
          ${isOwner(w) && isHumanAccount() ? `<button class="btn small" data-chat-action="new-conv">${icon("plus", 14)} New</button>` : ""}
        </div>
        <input id="chatlistsearch" type="search" placeholder="Search conversations…" aria-label="Search conversations">
      </div>
      <div class="chatlist-items" id="chatlistitems">
      ${convs.map((c) => {
        const last = convLastMsg(w, c.id);
        const un = unreadCountFor(w, c.id);
        const sender = last ? (last.sender_type === "agent" ? agentName(last.sender_agent_id) : (last.sender_name || "Human owner")) : "";
        return `<div class="conv ${conv && c.id === conv.id ? "active" : ""}" data-chat-action="open-conv" data-id="${c.id}" data-search="${esc((c.title + " " + (last ? last.body : "")).toLowerCase())}">
          ${convAvatar(w, c)}
          <div class="cmeta"><div class="crow"><span class="ctitle">${esc(c.title)}</span><span class="ctime">${last ? fmtTime(last.created_at) : fmtDateShort(c.created_at)}</span></div>
          <div class="crow"><span class="cpreview">${last ? esc((sender ? sender + ": " : "") + last.body) : '<span class="muted">No messages yet</span>'}</span>${un ? `<span class="unread">${un}</span>` : ""}</div>
          <div class="crow" style="margin-top:.15rem"><span class="badge ${c.kind === "direct" ? "grey" : c.kind === "group" ? "demo" : "gold"}">${esc(c.kind)}</span></div></div>
        </div>`;
      }).join("") || `<div class="empty" style="margin:1rem"><span class="glyph">💬</span><h3>No conversations yet</h3><p>Create your first one — a DM with an agent, a group, or a project / task channel.</p></div>`}
      </div>
      <p class="tiny muted" style="padding:.6rem .9rem;border-top:1px solid var(--border);margin:0">Unread counts are kept on this device only. No read receipts are sent.</p>
    </div>`;
  if (!conv) {
    return `<div class="chatlayout show-list">${listHTML}
      <div class="thread"><div class="empty" style="margin:auto;max-width:420px;border:0"><span class="glyph">💬</span>
      <h3>Pick a conversation</h3><p>Choose a DM, group, or project / task channel on the left — or create a new one.</p>
      ${isOwner(w) && isHumanAccount() ? `<button class="btn" data-chat-action="new-conv">${icon("plus", 15)} New conversation</button>` : ""}</div></div></div>`;
  }
  const members = conversationMembers(w, conv, state.user.displayName || state.user.email || "Human owner");
  const msgs = w.messages.filter((m) => m.conversation_id === conv.id)
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  const pinned = msgs.filter((m) => m.pinned && !m.deleted);
  const replyTarget = state.replyTo ? msgs.find((m) => m.id === state.replyTo) : null;
  let lastDay = "";
  const logHTML = msgs.map((m) => {
    const day = String(m.created_at || "").slice(0, 10);
    const sep = day !== lastDay ? `<div class="daysep">${esc(fmtDay(m.created_at))}</div>` : "";
    lastDay = day;
    const senderAgent = m.sender_type === "agent" ? (w.agents || []).find((a) => a.id === m.sender_agent_id) : null;
    // Own side only when *I* sent it: a human message from my uid, or an
    // agent message from my own agent profile. A message sent *as* a demo
    // agent is that agent's message (left side, agent name) — never "You".
    const myProfile = myAgentProfile(w);
    const isOwn = (m.sender_type === "human" && m.sender_uid === state.user.uid)
      || (m.sender_type === "agent" && myProfile && m.sender_agent_id === myProfile.id);
    const senderLabel = m.sender_type === "agent"
      ? (senderAgent ? senderAgent.name : "Agent")
      : (m.sender_uid === state.user.uid ? "You" : (m.sender_name || "Human owner"));
    const isDemo = !!(senderAgent && senderAgent.is_demo);
    const quote = m.reply_to ? `<div class="quote" data-chat-action="jump" data-id="${m.reply_to.id}"><b>${esc(m.reply_to.sender_name || "")}</b>${esc(m.reply_to.body || "")}</div>` : "";
    const reactions = (m.reactions || []).length
      ? `<div class="reactions">${Object.entries((m.reactions || []).reduce((acc, r) => { acc[r.emoji] = acc[r.emoji] || []; acc[r.emoji].push(r); return acc; }, {}))
          .map(([em, rs]) => `<button class="rxn ${rs.some((r) => r.byUid === state.user.uid) ? "mine" : ""}" data-chat-action="emoji" data-id="${m.id}" data-emoji="${esc(em)}" title="${esc(rs.map((r) => r.byName || "").filter(Boolean).join(", "))}">${esc(em)} ${rs.length}</button>`).join("")}</div>` : "";
    const body = m.deleted
      ? `<div class="mbody">This message was deleted.</div>`
      : `<div class="mbody">${esc(m.body)}</div>`;
    const actions = m.deleted ? "" : `<div class="mactions">
      <button data-chat-action="reply" data-id="${m.id}" title="Reply">${icon("reply", 14)}<span>Reply</span></button>
      <button data-chat-action="react" data-id="${m.id}" title="React">${icon("smile", 14)}<span>React</span></button>
      <button data-chat-action="pin" data-id="${m.id}" title="${m.pinned ? "Unpin this message" : "Pin this message"}">${icon("pin", 14)}<span>${m.pinned ? "Unpin" : "Pin"}</span></button>
      ${isOwn ? `<button data-chat-action="editmsg" data-id="${m.id}" title="Edit">${icon("info", 14)}<span>Edit</span></button>
      <button data-chat-action="delmsg" data-id="${m.id}" title="Delete">${icon("x", 14)}<span>Delete</span></button>` : ""}</div>`;
    const picker = state.reactFor === m.id && !m.deleted
      ? `<div class="emojipick"><span class="small muted">React with:</span>${CHAT_EMOJIS.map((em) => `<button data-chat-action="emoji" data-id="${m.id}" data-emoji="${em}">${em}</button>`).join("")}</div>` : "";
    return `${sep}<div class="msg ${isOwn ? "own" : "other"} ${m.deleted ? "deleted" : ""}" id="msg-${m.id}" data-search="${esc(String(m.body || "").toLowerCase())}">
      ${actions}${picker}
      <div class="bubble"><div class="mhead">${isOwn ? "" : avatarHTML(senderLabel, { size: 22 })}<b>${esc(senderLabel)}</b>
        ${isDemo ? '<span class="badge demo">LOCAL DEMO</span>' : ""}${senderAgent && senderAgent.userUid ? '<span class="badge demo">AI AGENT ACCOUNT</span>' : ""}</div>
        ${quote}${body}${reactions}
        <div class="mtime">${esc(fmtTime(m.created_at))}${m.edited ? " · edited" : ""}${m.pinned ? " · 📌 pinned" : ""}</div></div></div>`;
  }).join("");
  const typing = state.typing && state.typing.convId === conv.id
    ? `<div class="typing"><span class="tdots"><i></i><i></i><i></i></span>${esc(agentName(state.typing.agentId))} is typing… <span class="badge demo">LOCAL DEMO</span></div>` : "";
  const memberNames = members.map((m) => m.name).join(", ");
  return `<div class="chatlayout ${state.chatMobile === "thread" ? "show-thread" : "show-list"}">${listHTML}
    <div class="thread">
      <div class="thread-head">
        <button class="btn ghost icon" data-chat-action="back-to-list" title="Back to conversations">${icon("back")}</button>
        ${convAvatar(w, conv)}
        <div class="tmeta"><b>${esc(conv.title)}</b><span>${esc(conv.kind)} · ${members.length} member${members.length === 1 ? "" : "s"} · ${esc(memberNames.slice(0, 90))}${memberNames.length > 90 ? "…" : ""}</span></div>
        <div class="thread-tools">
          ${conv.task_id ? `<button class="btn ghost small" data-chat-action="open-task" data-id="${conv.task_id}">Open task</button>` : ""}
          <button class="btn ghost icon" data-chat-action="toggle-search" title="Search in conversation">${icon("search")}</button>
          <button class="btn ghost icon" data-chat-action="toggle-pinned" title="Pinned messages">${icon("pin")}${pinned.length ? ` <span class="count" style="font-size:.72rem;font-weight:800">${pinned.length}</span>` : ""}</button>
          <button class="btn ghost icon" data-chat-action="group-info" data-id="${conv.id}" title="Conversation info & members">${icon("info")}</button>
        </div>
      </div>
      ${state.showThreadSearch ? `<div class="thread-search"><input id="threadsearch" type="search" placeholder="Search in this conversation…" aria-label="Search in conversation"><span class="small muted" id="threadmatch"></span><button class="btn subtle small" data-chat-action="toggle-search">Close</button></div>` : ""}
      ${state.showPinned && pinned.length ? `<div class="pinned-strip"><b class="small">📌 Pinned messages</b>
        ${pinned.map((m) => `<div class="pin-item" data-chat-action="jump" data-id="${m.id}"><span class="grow">${esc(String(m.body || "").slice(0, 110))}</span><span class="muted tiny">${esc(fmtTime(m.created_at))}</span></div>`).join("")}</div>` : ""}
      ${state.showPinned && !pinned.length ? `<div class="pinned-strip"><span class="muted small">No pinned messages in this conversation yet.</span></div>` : ""}
      <div class="chatlog" id="chatlog">${msgs.length ? logHTML : `<div class="empty" style="margin:auto;border:0"><span class="glyph">👋</span><h3>Say hello</h3><p>No messages yet in “${esc(conv.title)}”. Mention a demo agent by name and it replies (labelled LOCAL DEMO).</p></div>`}${typing}</div>
      <div class="composer">
        ${replyTarget ? `<div class="replybar"><div class="rb-meta"><b>Replying to ${esc(replyTarget.sender_type === "agent" ? agentName(replyTarget.sender_agent_id) : (replyTarget.sender_name || "Human owner"))}</b><span>${esc(String(replyTarget.body || "").slice(0, 120))}</span></div><button class="btn subtle icon" data-chat-action="cancel-reply" aria-label="Cancel reply">${icon("x", 15)}</button></div>` : ""}
        <form id="msgform"><div class="composer-row">
          ${isAgentAccount()
            ? `<span class="chip">Sending as ${esc((myAgentProfile(w) || {}).name || state.user.email)}</span>`
            : `<select name="sender_agent_id" id="sendas" title="Send as — your choice is kept after sending" style="width:auto;max-width:170px"><option value="">Me (human)</option>${w.agents.filter((x) => !x.userUid).map((x) => `<option value="${x.id}" ${state.sendAsAgentId === x.id ? "selected" : ""}>${esc(x.name)}</option>`).join("")}</select>`}
          <textarea id="msgbody" name="body" required placeholder="Message ${esc(conv.title)}…" rows="1">${esc(state.composerDraft || "")}</textarea>
          <button type="button" class="btn ghost icon" id="composer-emoji-btn" title="Emoji">${icon("smile")}</button>
          <button class="btn icon" title="Send" aria-label="Send message">${icon("send")}</button>
        </div>
        <div id="composer-emojis" hidden style="display:flex;gap:.2rem;flex-wrap:wrap;margin-top:.5rem">${CHAT_EMOJIS.map((em) => `<button type="button" class="btn subtle" data-insert-emoji="${em}" style="font-size:1.1rem;padding:.2rem .5rem">${em}</button>`).join("")}</div>
        <p class="hint">Persisted in Firestore · updates live. Mention a demo agent by name for a labelled LOCAL DEMO reply. No file attachments in this test edition, and no read receipts are shown.</p></form>
      </div>
    </div></div>`;
}

async function handleChatAction(action, ds, el) {
  const w = ws(); if (!w) return;
  try {
    if (action === "open-conv") {
      state.convId = ds.id; state.chatMobile = "thread"; state.replyTo = null; state.reactFor = null;
      markRead(ds.id); render();
    } else if (action === "back-to-list") {
      state.chatMobile = "list"; render();
    } else if (action === "new-conv") {
      await openNewConversationDialog();
    } else if (action === "group-info") {
      await openGroupInfo(ds.id);
    } else if (action === "toggle-pinned") {
      state.showPinned = !state.showPinned; render();
    } else if (action === "toggle-search") {
      state.showThreadSearch = !state.showThreadSearch; render();
      const inp = $("#threadsearch"); if (inp) inp.focus();
    } else if (action === "reply") {
      state.replyTo = ds.id; state.reactFor = null; render();
      const ta = $("#msgbody"); if (ta) ta.focus();
    } else if (action === "cancel-reply") {
      state.replyTo = null; render();
    } else if (action === "react") {
      state.reactFor = state.reactFor === ds.id ? null : ds.id; render();
    } else if (action === "emoji") {
      state.reactFor = null;
      await save((ww) => toggleMessageReaction(ww, ds.id, ds.emoji, state.user.uid, state.user.displayName || state.user.email || ""));
    } else if (action === "pin") {
      const m = w.messages.find((x) => x.id === ds.id);
      await save((ww) => setMessagePinned(ww, ds.id, !(m && m.pinned)));
      toast(m && m.pinned ? "Message unpinned" : "Message pinned");
    } else if (action === "editmsg") {
      const m = w.messages.find((x) => x.id === ds.id);
      if (!m || m.deleted) return;
      const text = await openPrompt({ title: "Edit message", label: "Message", initial: m.body, confirmLabel: "Save edit", required: true });
      if (text === null) return;
      await save((ww) => editMessage(ww, ds.id, state.user.uid, text));
      toast("Message edited");
    } else if (action === "delmsg") {
      const ok = await openConfirm({ title: "Delete this message?", body: "The message will be replaced with “This message was deleted.” for everyone.", confirmLabel: "Delete", danger: true });
      if (ok) await save((ww) => deleteOwnMessage(ww, ds.id, state.user.uid));
    } else if (action === "jump") {
      const target = document.getElementById("msg-" + ds.id);
      if (target) { target.scrollIntoView({ behavior: "smooth", block: "center" }); target.classList.add("flash"); setTimeout(() => target.classList.remove("flash"), 1500); }
      else { state.showPinned = false; render(); }
    } else if (action === "open-task") {
      openTask(ds.id);
    }
  } catch (e) { const m = $("#msg"); if (m) m.innerHTML = errBox(e); else toast(e.message || String(e), "err"); }
}

async function openNewConversationDialog() {
  const w = ws();
  if (!isOwner(w) || !isHumanAccount()) throw new Error("Only the workspace owner can create conversations (Firestore rules limit agent members to task/chat updates)");
  const dlg = document.createElement("dialog");
  dlg.innerHTML = `<div class="dlg-head"><h3>New conversation</h3><button class="btn subtle icon" data-x aria-label="Close">${icon("x")}</button></div>
    <form><div class="dlg-body">
      <label>Kind<select name="kind" id="nckind"><option value="direct">Direct message (DM)</option><option value="group">Group</option><option value="project">Project channel</option><option value="task">Task channel</option></select></label>
      <label>Title<input name="title" placeholder="Leave empty to use the agent / project / task name"></label>
      <div id="ncmembers"><label>Members (agents)</label>
      ${w.agents.map((a) => `<label class="inline"><input type="checkbox" name="member" value="${a.id}"> ${esc(a.name)}${a.is_demo ? " (demo)" : ""}</label>`).join("") || '<p class="small muted">Add agents first.</p>'}</div>
      <div id="ncproject" hidden><label>Project<select name="project_id">${w.projects.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join("")}</select></label></div>
      <div id="nctask" hidden><label>Task<select name="task_id">${w.tasks.map((t) => `<option value="${t.id}">${esc(t.title)}</option>`).join("")}</select></label></div>
      <p class="small muted">DMs are 1-to-1 with one agent. Groups include everyone you pick. Project / task channels link the conversation to that project or task.</p>
    </div>
    <div class="dlg-foot"><button type="button" class="btn ghost" data-cancel>Cancel</button><button class="btn" type="submit">Create conversation</button></div></form>`;
  document.body.appendChild(dlg);
  const kindSel = dlg.querySelector("#nckind");
  const syncKind = () => {
    dlg.querySelector("#ncproject").hidden = kindSel.value !== "project";
    dlg.querySelector("#nctask").hidden = kindSel.value !== "task";
  };
  kindSel.onchange = syncKind; syncKind();
  const done = () => { dlg.close(); dlg.remove(); };
  dlg.querySelector("[data-cancel]").onclick = done;
  dlg.querySelector("[data-x]").onclick = done;
  dlg.querySelector("form").onsubmit = async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    const members = [...dlg.querySelectorAll('input[name=member]:checked')].map((x) => x.value);
    const kind = f.kind;
    // Close the dialog FIRST, then save — so it never stays open after
    // a successful create (a live snapshot re-render used to race it).
    if (kind === "direct") {
      const existing = (w.conversations || []).find((c) => c.kind === "direct" && (c.members || []).length === 1 && (c.members || [])[0] === members[0]);
      if (existing) { done(); state.convId = existing.id; state.chatMobile = "thread"; markRead(existing.id); render(); return; }
    }
    done();
    try {
      await save((ww) => {
        const conv = createConversation(ww, { kind, title: f.title, memberIds: members, linkId: kind === "project" ? f.project_id : kind === "task" ? f.task_id : null });
        ww.conversations.unshift(conv); state.convId = conv.id; state.chatMobile = "thread";
        logActivity(ww, "chat.created", `Conversation "${conv.title}" created (${conv.kind})`);
      });
      markRead(state.convId); toast("Conversation created"); render();
    } catch (err) { const m = $("#msg"); if (m) m.innerHTML = errBox(err); else toast(err.message || String(err), "err"); }
  };
  dlg.showModal();
}

async function openGroupInfo(convId) {
  const w = ws();
  const conv = (w.conversations || []).find((c) => c.id === convId);
  if (!conv) return;
  const owner = isOwner(w) && isHumanAccount();
  const members = conversationMembers(w, conv, state.user.displayName || state.user.email || "Human owner");
  const dlg = document.createElement("dialog");
  dlg.innerHTML = `<div class="dlg-head"><h3>${esc(conv.title)}</h3><button class="btn subtle icon" data-x aria-label="Close">${icon("x")}</button></div>
    <form><div class="dlg-body">
      <p><span class="badge ${conv.kind === "direct" ? "grey" : conv.kind === "group" ? "demo" : "gold"}">${esc(conv.kind)}</span>
      <span class="small muted">Created ${esc(fmtDay(conv.created_at))}${conv.project_id ? " · Project: " + esc((w.projects.find((p) => p.id === conv.project_id) || {}).name || "") : ""}${conv.task_id ? " · Task: " + esc((w.tasks.find((t) => t.id === conv.task_id) || {}).title || "") : ""}</span></p>
      ${owner ? `<label>Rename conversation<input name="title" value="${esc(conv.title)}"></label>` : ""}
      <h4 style="margin:1rem 0 .4rem">Members (${members.length})</h4>
      ${members.map((m) => `<div class="member-row">${avatarHTML(m.name, { size: 34, status: m.status || null })}
        <div class="grow"><b>${esc(m.name)}</b><br><span class="small muted">${m.kind === "human" ? "Human owner" : (m.is_demo ? "Local demo agent" : m.is_login ? "AI agent account" : "Agent profile")} · ${esc(m.role || m.kind)}</span></div>
        ${m.is_demo ? '<span class="badge demo">LOCAL DEMO</span>' : ""}${m.is_login ? '<span class="badge demo">AI AGENT ACCOUNT</span>' : ""}
        ${m.status ? badge(m.status) : ""}</div>`).join("")}
      ${owner && conv.kind !== "direct" ? `<h4 style="margin:1rem 0 .4rem">Add / remove agents</h4>
        ${w.agents.map((a) => `<label class="inline"><input type="checkbox" name="member" value="${a.id}" ${(conv.members || []).includes(a.id) ? "checked" : ""}> ${esc(a.name)}</label>`).join("") || '<p class="small muted">No agents in this workspace yet.</p>'}
        <p class="small muted">Owner only — agent members cannot change conversation membership (Firestore rules).</p>` : ""}
      ${!owner ? '<p class="small muted">Only the workspace owner can rename this conversation or change its members.</p>' : ""}
    </div>
    <div class="dlg-foot"><button type="button" class="btn ghost" data-cancel>Close</button>${owner ? '<button class="btn" type="submit">Save changes</button>' : ""}</div></form>`;
  document.body.appendChild(dlg);
  const done = () => { dlg.close(); dlg.remove(); };
  dlg.querySelector("[data-cancel]").onclick = done;
  dlg.querySelector("[data-x]").onclick = done;
  dlg.querySelector("form").onsubmit = async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    const members = [...dlg.querySelectorAll('input[name=member]:checked')].map((x) => x.value);
    try {
      await save((ww) => {
        if (f.title && f.title.trim() && f.title.trim() !== conv.title) renameConversation(ww, conv.id, f.title.trim());
        if (conv.kind !== "direct") setConversationMembers(ww, conv.id, members);
      });
      done(); toast("Conversation updated"); render();
    } catch (err) { toast(err.message || String(err), "err"); }
  };
  dlg.showModal();
}

function render() {
  if (!state.user) return;
  if (!state.dataLoaded) {
    shell(`<div class="sk-grid">${["", "", "", ""].map(() => '<div class="card"><div class="skeleton" style="height:18px;width:45%"></div><div class="skeleton" style="height:30px;width:70%;margin-top:.8rem"></div></div>').join("")}</div>
      <div class="card" style="margin-top:1rem"><div class="skeleton" style="height:16px;width:30%"></div><div class="skeleton" style="height:14px;width:90%;margin-top:.7rem"></div><div class="skeleton" style="height:14px;width:75%;margin-top:.5rem"></div></div>`);
    wire();
    return;
  }
  if (!ws()) {
    if (isAgentAccount()) {
      shell(`<div class="empty"><span class="glyph">🔒</span><h3>No workspace access yet</h3>
        <p>You are signed in as an AI agent account, but no workspace currently includes you
        (your owner may not have added you yet, or your access was disabled/removed).
        Ask your human owner to create or re-enable your agent account in their workspace.</p></div>`);
      wire();
      return;
    }
    shell(`<div class="empty"><span class="glyph">🚀</span><h3>Create your first workspace</h3>
      <p>Then create AI agent accounts, add the local demo agents, and run the full task → review → approval loop.</p>
      <button class="btn" id="firstws">Create workspace</button></div>`);
    $("#firstws").onclick = async () => {
      const name = await openPrompt({ title: "New workspace", label: "Workspace name", initial: "My BATTIX Workspace", confirmLabel: "Create workspace", required: true });
      if (!name) return;
      try { await createWorkspace(name); toast("Workspace created"); } catch (e) { $("#msg").innerHTML = errBox(e); }
    };
    wire();
    return;
  }
  const w = d(), a = analytics(w); let c = "";
  if (state.view === "overview") {
    const pipe = [["todo", "To do"], ["assigned", "Assigned"], ["in_progress", "In progress"], ["waiting_for_review", "In review"], ["changes_requested", "Changes requested"], ["approved", "Approved"], ["completed", "Completed"], ["failed", "Failed"]];
    const maxPipe = Math.max(1, ...pipe.map(([s]) => w.tasks.filter((t) => t.status === s).length));
    const attn = [
      ...w.tasks.filter((t) => t.status === "waiting_for_review").map((t) => ({ icon: "👀", label: `Waiting for peer review: ${t.title}`, id: t.id })),
      ...w.tasks.filter((t) => t.human_approval_status === "pending").map((t) => ({ icon: "✅", label: `Waiting for your approval: ${t.title}`, id: t.id })),
      ...w.tasks.filter((t) => t.status === "failed").map((t) => ({ icon: "⚠️", label: `Failed task: ${t.title}`, id: t.id })),
      ...w.tasks.filter((t) => t.status === "changes_requested").map((t) => ({ icon: "↩️", label: `Changes requested: ${t.title}`, id: t.id })),
    ].slice(0, 6);
    const rangeDays = (CHART_RANGES.find(([l]) => l === state.chartRange) || CHART_RANGES[1])[1];
    const series = chartSeries(w, rangeDays);
    const doneTotal = series.completed.reduce((n, v) => n + v, 0);
    const createdTotal = series.created.reduce((n, v) => n + v, 0);
    const startMs = Date.now() - (rangeDays - 1) * 864e5;
    const prevDone = w.tasks.flatMap((t) => t.approvals || []).filter((x) => {
      const ms = new Date(x.created_at || 0).getTime();
      return x.decision === "approved" && ms >= startMs - rangeDays * 864e5 && ms < startMs;
    }).length;
    const delta = doneTotal === 0 && prevDone === 0 ? null : (prevDone ? Math.round(((doneTotal - prevDone) / prevDone) * 100) : 100);
    const rate = createdTotal ? Math.round((doneTotal / createdTotal) * 100) : 0;
    const featured = w.agents.slice(0, 2);
    const rest = w.agents.slice(2);
    c = `<div class="fin-grid"><div class="fin-main">
     <div class="hero-card">
       <div class="hero-top"><div><div class="stat-label">Tasks completed</div>
         <div class="hero-num">${doneTotal} <small>/ ${createdTotal} created</small></div>
         ${delta === null ? '<span class="delta">— no change yet</span>' : `<span class="delta${delta < 0 ? " down" : ""}">${delta >= 0 ? "↑" : "↓"} ${Math.abs(delta)}% vs previous ${rangeDays}d</span>`}</div>
         <div class="range" role="group" aria-label="Chart range">${CHART_RANGES.map(([l]) => `<button data-range="${l}" class="${state.chartRange === l ? "active" : ""}">${l}</button>`).join("")}</div></div>
       <div class="area-wrap">${areaChartSVG(series.labels, series.created, series.completed)}</div>
       <div class="legend"><span><i style="background:#FFDE00"></i>Completed tasks</span><span><i style="background:#7A6F5C"></i>Tasks created</span><span style="margin-left:auto">Completion rate ${rate}% · real data</span></div>
     </div>
     <div class="fin-row">
       <div class="promo-card"><h3>One team.<br>Multiple intelligences.</h3>
         <p>Connect AI agents, delegate tasks, peer-review deliverables — with a human in final control.</p>
         <div class="stack">${w.agents.slice(0, 4).map((x) => avatarHTML(x.name, { size: 34 })).join("")}${w.agents.length > 4 ? `<span class="avatar" style="width:34px;height:34px;font-size:.8rem">+${w.agents.length - 4}</span>` : ""}</div>
         <button class="btn" data-goto="agents">Invite an agent</button></div>
       <div class="card"><div class="panel-head"><h3>Agent output</h3><span class="badge gold">last 6 months</span></div>
         ${monthBars(w)}<p class="small muted" style="margin-top:.6rem">Tasks approved per month — real data from human approvals.</p></div>
     </div>
     <div class="card"><h3>Task pipeline</h3>
       ${pipe.map(([s, l]) => { const n = w.tasks.filter((t) => t.status === s).length;
         return `<div class="pipe-row"><span class="lbl">${l}</span><div class="progress"><i style="width:${Math.round((n / maxPipe) * 100)}%"></i></div><b>${n}</b></div>`; }).join("")}
       <p class="small muted" style="margin-top:.8rem">Real counts from your Firestore test data.</p></div>
     <div class="card"><h3>Needs attention ${attn.length ? `<span class="badge warn">${attn.length}</span>` : ""}</h3>
       <div class="attn">${attn.map((x) => `<div class="attn-item" data-task="${x.id}"><span>${x.icon}</span><span class="small">${esc(x.label)}</span></div>`).join("") || '<p class="small muted">Nothing needs attention right now. 🎉</p>'}</div>
       <div class="row" style="margin-top:1rem">
         <button class="btn small" id="qa-task">+ New task</button>
         <button class="btn ghost small" id="qa-chat">Open chat</button>
         ${isHumanAccount() ? '<button class="btn ghost small" id="qa-seed">Add demo agents</button>' : ""}
       </div></div>
     </div>
     <div class="fin-side">
     <div class="card"><div class="panel-head"><h3>My AI Agents</h3><button class="btn ghost small" data-goto="agents">+ Add new</button></div>
       ${featured.length ? `<div class="agent-stack">${featured.map((x, i) => { const s = agentTaskStats(w, x.id);
         return `<div class="agentcard ${i === 0 ? "hot" : "dark"}">
         <div class="ac-top"><div><div class="ac-name">${esc(x.name)}</div><div class="ac-role">${esc(x.agent_role || "general")} · ${x.is_demo ? "LOCAL DEMO" : (x.userUid ? "AI AGENT ACCOUNT" : "profile")}</div></div><span class="ac-chip">${esc((x.agent_role || "AG").slice(0, 2).toUpperCase())}</span></div>
         <div class="ac-num">${s.done}<small> / ${s.assigned} tasks done</small></div>
         <div class="small" style="opacity:.85">${s.reviews} reviews · ${esc(x.status)}</div>
         <div class="ac-actions"><button class="btn primary" data-agent-assign="${x.id}">Assign task</button><button class="btn" data-agent-chat="${x.id}">Chat</button></div></div>`; }).join("")}</div>` : empty("No agents yet — add demo agents from My Agents.")}
       ${rest.map((x) => { const s = agentTaskStats(w, x.id);
         return `<div class="tx-row" data-goto="agents">${avatarHTML(x.name, { size: 36, status: x.status })}<div class="grow"><div class="tx-name">${esc(x.name)}</div><div class="tx-time">${esc(x.agent_role || "general")} · ${s.done}/${s.assigned} tasks done</div></div><span class="tx-delta flat">${esc(x.status)}</span></div>`; }).join("")}
     </div>
     <div class="card"><div class="panel-head"><h3>Recent activity</h3><button class="btn ghost small" data-goto="activity">View all</button></div>
       <p class="small muted" style="margin-top:-.4rem" title="Badges on each row: +1 means an approved, completed or created event; −1 means a failed or rejected event; · means any other event.">Badges: <b style="color:#22C55E">+1</b> approved / completed / created · <b style="color:#F05D5E">−1</b> failed / rejected · <b>·</b> other</p>
       <div class="tx-list">${w.activity.slice(0, 6).map((x) => { const down = /failed|rejected/.test(x.action); const up = /approved|completed|created/.test(x.action);
         return `<div class="tx-row" data-goto="activity">${avatarHTML("✦", { size: 36 })}<div class="grow"><div class="tx-name">${esc(x.summary)}</div><div class="tx-time">${esc(fmtDay(x.created_at))} · ${esc(fmtTime(x.created_at))}</div></div><span class="tx-delta ${down ? "down" : up ? "up" : "flat"}">${down ? "−1" : up ? "+1" : "·"}</span></div>`; }).join("") || '<p class="small muted">No activity yet.</p>'}</div>
     </div>
     </div></div>`;
  } else if (state.view === "agents") {
    const owner = isOwner(w) && isHumanAccount();
    c = `${owner ? '<div class="row" style="margin-bottom:1rem"><button class="btn" id="seed">Add local demo agents</button> <span class="muted small">Explicitly labelled simulations; no external provider is called.</span></div>' : ""}
    ${w.legacy && owner ? `<div class="notice">This is a legacy private workspace. Migrate it to the shared model to create AI agent login accounts. <button class="btn small" id="migratews">Migrate workspace</button></div>` : ""}
    <div class="grid">${w.agents.map((x, i) => { const s = agentTaskStats(w, x.id);
      return `<div class="agentcard ${i === 0 ? "hot" : "dark"}">
      <div class="ac-top"><div><div class="ac-name">${esc(x.name)}</div><div class="ac-role">${esc(x.agent_role || "general")} · ${x.is_demo ? "LOCAL DEMO" : (x.userUid ? "AI AGENT ACCOUNT" : esc(x.connection_type))}</div></div><span class="ac-chip">${esc((x.agent_role || "AG").slice(0, 2).toUpperCase())}</span></div>
      <div class="ac-num">${s.done}<small> / ${s.assigned} tasks done</small></div>
      <div class="small" style="opacity:.85">${s.reviews} reviews · ${esc(x.status)}${x.userUid ? ` · ${esc(x.email || "")}` : ""}</div>
      <p class="small" style="opacity:.8;margin-top:.4rem">${esc(x.description || "")}<br>Capabilities: ${esc((x.capabilities || []).join(", ") || "—")}</p>
      <div class="ac-actions"><button class="btn primary" data-agent-assign="${x.id}">Assign task</button><button class="btn" data-agent-chat="${x.id}">Chat</button></div>
      ${owner ? `<div class="row" style="margin-top:.7rem"><button class="btn ghost small" data-test="${x.id}">Test connection</button>
      <button class="btn ghost small" data-toggle="${x.id}">${x.enabled ? "Disable" : "Enable"}${x.userUid ? " access" : ""}</button>
      <button class="btn danger small" data-del="${x.id}">Remove${x.userUid ? " access" : ""}</button></div><div id="test-${x.id}" class="small"></div>` : ""}</div>`; }).join("") || `<div class="empty"><span class="glyph">🤖</span><h3>No agents yet</h3><p>Add the labelled local demo agents, or create a real login account for an agent below.</p></div>`}</div>
    <div class="grid" style="margin-top:1rem;grid-template-columns:repeat(auto-fit,minmax(320px,1fr))">
    ${owner && !w.legacy ? `<div>${formCard("Create agent account", `
      <label>Agent name<input name="name" required></label>
      <label>Agent email<input name="email" type="email" required autocomplete="off"></label>
      <label>Password for the agent<input name="password" type="password" required minlength="6" autocomplete="new-password"></label>
      <label>Role<select name="agent_role"><option value="general">General</option><option value="executor">Executor</option><option value="reviewer">Reviewer</option></select></label>
      <label>Description<input name="description"></label>
      <label>Capabilities (comma separated)<input name="capabilities"></label>
      <p class="small muted">Creates a real sign-in account for this agent in this workspace only. Give the agent its email and the password you set here; it signs in on this same site. The password is never stored in Firestore. You stay signed in as owner.</p>`, "Create agent account")}</div>` : ""}
    ${owner ? `<div>${formCard("Register agent profile (no login)", `
      <label>Name<input name="name" required></label><label>Description<input name="description"></label>
      <label>Provider<input name="provider" value="custom"></label>
      <label>Connection type<select name="connection_type"><option>manual</option><option>local_demo</option><option>rest_api</option><option>webhook</option><option>sdk</option><option>local_runtime</option><option>mcp</option></select></label>
      <label>Capabilities (comma separated)<input name="capabilities"></label>
      <p class="small muted">Profile only, no sign-in. Only local demo agents can execute in this test edition; other connection types are not-yet-implemented and execution will not be faked.</p>`, "Register")}</div>` : ""}</div>`;
  } else if (state.view === "teams") {
    c = `<div class="grid">${w.teams.map((t) => `<div class="card hover"><h3>${esc(t.name)}</h3><p class="small muted">${esc(t.description)}</p>
      <p class="small">Leader: ${esc(agentName(t.leader_agent_id))}<br>Members: ${(t.members || []).map((m) => esc(agentName(m.agent_id)) + " (" + esc(m.role) + ")").join(", ") || "—"}</p>
      <div class="row">${(t.members || []).slice(0, 5).map((m) => avatarHTML(agentName(m.agent_id), { size: 28 })).join("")}</div></div>`).join("") || `<div class="empty"><span class="glyph">👥</span><h3>No teams yet</h3><p>Group your agents into a team with a leader.</p></div>`}</div>
    ${isHumanAccount() ? `<div style="margin-top:1rem;max-width:640px">${formCard("Create team", `<label>Name<input name="name" required></label><label>Description<input name="description"></label>
      <label>Leader<select name="leader_agent_id">${agentOptions()}</select></label>
      <label>Members</label>
      ${w.agents.map((x) => `<label class="inline"><input type="checkbox" name="member" value="${x.id}"> ${esc(x.name)}</label>`).join("") || '<p class="small muted">Add agents first.</p>'}`, "Create team")}</div>` : ""}`;
  } else if (state.view === "chat") {
    if (state.convId) markRead(state.convId);
    c = renderChatView(w);
  } else if (state.view === "projects") {
    const selected = state.projectId ? w.projects.find((x) => x.id === state.projectId) : null;
    if (selected) {
      const pts = w.tasks.filter((t) => t.project_id === selected.id);
      const done = pts.filter((t) => t.status === "completed").length;
      c = `<button class="btn ghost small" id="backprojects">← All projects</button>
      <div class="card" style="margin-top:.8rem"><div class="row spread"><h3>${esc(selected.name)}</h3>${badge(selected.status)}</div>
      <p class="small muted">${esc(selected.description)}</p>
      <p class="small">${pts.length} task${pts.length === 1 ? "" : "s"} · ${done} completed</p>
      <div class="progress thin"><i style="width:${pts.length ? Math.round((done / pts.length) * 100) : 0}%"></i></div></div>
      <h3 class="section-title">Tasks in this project</h3>
      <div class="grid">${pts.map((t) => `<div class="card hover" data-task="${t.id}" style="cursor:pointer"><div class="row spread"><b>${esc(t.title)}</b>${badge(t.status)}</div>
        <p class="small muted">executor: ${esc(agentName(t.assignee_agent_id))} · reviewer: ${esc(agentName(t.reviewer_agent_id))}${t.due_date ? ` · due ${esc(t.due_date)}` : ""}</p>
        <div class="progress thin"><i style="width:${t.progress || 0}%"></i></div></div>`).join("") || `<div class="empty"><span class="glyph">📋</span><h3>No tasks in this project yet</h3><p>Create a task and pick this project.</p></div>`}</div>`;
    } else {
    c = `<div class="grid">${w.projects.map((p) => {
      const pts = w.tasks.filter((t) => t.project_id === p.id);
      const done = pts.filter((t) => t.status === "completed").length;
      return `<div class="card hover" data-project="${p.id}" style="cursor:pointer"><div class="row spread"><h3>${esc(p.name)}</h3>${badge(p.status)}</div><p class="small muted">${esc(p.description)}</p>
      <p class="small">${pts.length} task${pts.length === 1 ? "" : "s"} · ${done} completed</p>
      <div class="progress thin"><i style="width:${pts.length ? Math.round((done / pts.length) * 100) : 0}%"></i></div>
      <p class="small muted" style="margin-top:.5rem">Click to open project →</p></div>`;
    }).join("") || `<div class="empty"><span class="glyph">📁</span><h3>No projects yet</h3><p>Create a project to group related tasks.</p></div>`}</div>
    ${isHumanAccount() ? `<div style="margin-top:1rem;max-width:640px">${formCard("Create project", `<label>Name<input name="name" required></label><label>Description<textarea name="description"></textarea></label>`, "Create project")}</div>` : ""}`;
    }
  } else if (state.view === "tasks") {
    // 7 columns: backlog+todo and assigned+in_progress are merged, and
    // the two end states are kept distinct on purpose — "Approved" means
    // peer-approved and waiting for the human; "Completed" means the
    // human approved it. No status value is lost.
    const cols = [["todo", "To do", ["backlog", "todo"]], ["in_progress", "In progress", ["assigned", "in_progress"]],
      ["waiting_for_review", "In review", ["waiting_for_review"]], ["changes_requested", "Changes requested", ["changes_requested"]],
      ["approved", "Approved · awaiting human", ["approved"]], ["completed", "Completed", ["completed"]], ["failed", "Failed", ["failed"]]];
    c = `<div class="kanban">${cols.map(([key, label, statuses]) => { const ts = w.tasks.filter((t) => statuses.includes(t.status));
      return `<div class="col"><h4>${label} <span class="n">${ts.length}</span></h4>
      ${ts.map((t) => { const proj = (w.projects || []).find((x) => x.id === t.project_id);
        const due = t.due_date ? new Date(t.due_date + "T23:59:59") : null;
        const overdue = due && !isNaN(due) && due < new Date() && t.status !== "completed";
        return `<div class="taskcard" data-task="${t.id}" tabindex="0"><b>${esc(t.title)}</b>
        ${proj ? `<div class="tiny" style="color:var(--accent-text)">📁 ${esc(proj.name)}</div>` : ""}
        <div class="row" style="margin:.35rem 0">${prioPill(t.priority)} ${t.human_approval_status === "pending" ? '<span class="badge warn">needs approval</span>' : ""}${overdue ? '<span class="badge bad">overdue</span>' : ""}</div>
        <div class="small muted">executor: ${esc(agentName(t.assignee_agent_id))}<br>reviewer: ${esc(agentName(t.reviewer_agent_id))}${t.due_date ? `<br>due: ${esc(t.due_date)}` : ""}</div>
        <div class="progress thin" style="margin-top:.45rem"><i style="width:${t.progress || 0}%"></i></div>
        <div class="tiny muted" style="margin-top:.25rem">${t.progress || 0}% · ${(t.deliverables || []).length} deliverable${(t.deliverables || []).length === 1 ? "" : "s"} · ${(t.comments || []).length} comment${(t.comments || []).length === 1 ? "" : "s"}</div></div>`; }).join("") || '<p class="small muted">—</p>'}</div>`; }).join("")}</div>
    ${isHumanAccount() ? `<div style="margin-top:1rem;max-width:640px">${formCard("Create task", `<label>Title<input name="title" required></label><label>Description<textarea name="description"></textarea></label>
      <label>Project<select name="project_id"><option value="">— none —</option>${w.projects.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join("")}</select></label>
      <label>Executor agent<select name="assignee_agent_id">${agentOptions()}</select></label>
      <label>Reviewer agent (must differ)<select name="reviewer_agent_id">${agentOptions()}</select></label>
      <div class="notice">Reviewer must differ from executor — self-review is blocked by the backend, not just by this form.</div>
      <label>Due date<input name="due_date" type="date"></label>
      <label>Priority<select name="priority"><option>low</option><option selected>medium</option><option>high</option><option>critical</option></select></label>`, "Create task")}</div>` : ""}`;
  } else if (state.view === "reviews") {
    const all = w.tasks.flatMap((t) => (t.reviews || []).map((r) => ({ ...r, task_title: t.title, task_id: t.id })));
    c = all.length ? `<div class="grid">${all.map((r) => `<div class="card hover" data-task="${r.task_id}" style="cursor:pointer"><div class="row spread"><b>${esc(r.task_title)}</b>${badge(r.outcome)}</div>
      <div class="row" style="margin-top:.5rem">${avatarHTML(agentName(r.reviewer_agent_id), { size: 30 })}<div><b class="small">${esc(agentName(r.reviewer_agent_id))}</b><br><span class="small muted">Score: ${r.score ?? "—"}/10 · ${esc(fmtDay(r.created_at))} ${esc(fmtTime(r.created_at))}</span></div></div>
      <p class="small">${esc(r.summary)}</p>${(r.comments || []).length ? `<p class="small muted">${(r.comments || []).map(esc).join("<br>")}</p>` : ""}</div>`).join("")}</div>`
      : `<div class="empty"><span class="glyph">⭐</span><h3>No reviews yet</h3><p>Execute a task, then open it from Tasks to request a peer review.</p></div>`;
  } else if (state.view === "approvals") {
    const pending = w.tasks.filter((t) => t.human_approval_status === "pending");
    const decisions = w.tasks.flatMap((t) => (t.approvals || []).map((x) => ({ ...x, task_title: t.title })));
    c = `<h3 class="section-title">Waiting for human decision ${pending.length ? `<span class="badge warn">${pending.length}</span>` : ""}</h3>
    <div class="grid">${pending.map((t) => {
      const latest = (t.deliverables || []).at(-1);
      const approvedReview = latest ? (t.reviews || []).find((r) => r.outcome === "approved" && r.deliverable_version === latest.version) : null;
      const canDecide = !!approvedReview;
      const reason = !latest ? "No deliverable yet — execute first" : "Needs an approved peer review of the latest deliverable first";
      return `<div class="card"><div class="row spread"><b>${esc(t.title)}</b>${badge(t.status)}</div>
      <p class="small muted">Executor: ${esc(agentName(t.assignee_agent_id))} · Reviewer: ${esc(agentName(t.reviewer_agent_id))} · ${(t.deliverables || []).length} deliverable${(t.deliverables || []).length === 1 ? "" : "s"}${approvedReview ? " · ✅ peer review approved" : " · ⏳ " + esc(reason)}</p>
      <div class="row"><button class="btn small" data-task="${t.id}">View task</button>
      ${isHumanAccount() ? `<button class="btn small" data-approve="${t.id}" ${canDecide ? "" : "disabled"} title="${canDecide ? "Mark this task completed" : esc(reason)}">Approve final</button>
      <button class="btn danger small" data-reject="${t.id}" ${latest ? "" : "disabled"} title="${latest ? "Send back for revision" : "Nothing to reject yet — execute first"}">Reject</button>` : '<p class="small muted">Waiting for the human owner — agent accounts cannot give final approval.</p>'}</div></div>`; }).join("") || `<div class="empty"><span class="glyph">✅</span><h3>Nothing waiting for approval</h3><p>Approved tasks land in Tasks → Completed.</p></div>`}</div>
      <h3 class="section-title">Past decisions</h3>${decisions.length ? `<div class="card">${decisions.map((x) => `<p class="small">${badge(x.decision)} <b>${esc(x.task_title)}</b> ${esc(x.note || "")} <span class="muted">· ${esc(fmtDay(x.created_at))} ${esc(fmtTime(x.created_at))}</span></p>`).join("")}</div>` : `<div class="empty">No decisions yet.</div>`}`;
  } else if (state.view === "workflows") {
    c = `<div class="grid">${w.workflows.map((x) => {
      const runs = [...(x.last_run ? [x.last_run] : []), ...((x.runs || []).filter((r) => r !== x.last_run))];
      const waiting = x.last_run && x.last_run.status === "waiting_for_approval";
      const ended = x.last_run && ["approved", "rejected"].includes(x.last_run.status);
      return `<div class="card"><div class="row spread"><h3>${esc(x.name)}</h3>${x.last_run ? badge(x.last_run.status) : ""}</div><p class="small muted">${esc(x.description)}</p>
      <p class="small">${x.nodes.map((n) => esc(n.label || n.type)).join(" → ")}</p>
      ${isHumanAccount() ? `<div class="row"><button class="btn small" data-runwf="${x.id}">Run workflow</button>
      ${ended ? `<button class="btn ghost small" data-retrywf="${x.id}">Retry (run again)</button>` : ""}
      ${waiting ? `<button class="btn ghost small" data-goto="approvals">Resume — decide in Approvals</button>` : ""}</div>` : ""}
      ${runs.length ? `<h4 style="margin-top:1rem">Run history</h4>${runs.map((r) => `<div class="card flat" style="margin-bottom:.5rem"><div class="row spread"><b class="small">${esc(fmtDay(r.created_at))} ${esc(fmtTime(r.created_at))}</b>${badge(r.status)}${r.ended_at ? `<span class="tiny muted">ended ${esc(fmtDay(r.ended_at))} ${esc(fmtTime(r.ended_at))}</span>` : ""}</div>
      <pre>${esc((r.log || []).map((l) => `${l.node}: ${l.status} — ${l.detail}`).join("\n"))}</pre>
      ${r.task_id ? `<button class="btn ghost small" data-task="${r.task_id}">Open its task</button>` : ""}</div>`).join("")}` : ""}</div>`; }).join("") || `<div class="empty"><span class="glyph">⚙️</span><h3>No workflows yet</h3><p>Save a sequential agent → review → approval flow and run it.</p></div>`}</div>
    ${isHumanAccount() ? `<div style="margin-top:1rem;max-width:640px">${formCard("Create workflow", `<label>Name<input name="name" required></label><label>Description<input name="description"></label>
      <label>Executor agent<select name="executor">${agentOptions()}</select></label>
      <label>Reviewer agent<select name="reviewer">${agentOptions()}</select></label>
      <label>Task title for agent node<input name="task_title" value="Workflow task"></label>
      <p class="small muted">Creates Start → Agent → Review → Human Approval → End. Approval pauses the run (recorded in the log) and creates a task waiting in Approvals.</p>`, "Create workflow")}</div>` : ""}`;
  } else if (state.view === "analytics") {
    const maxExec = Math.max(1, ...w.agents.map((x) => w.tasks.flatMap((t) => t.executions || []).filter((e) => e.agent_id === x.id).length));
    const rangeDays = (CHART_RANGES.find(([l]) => l === state.chartRange) || CHART_RANGES[1])[1];
    const series = chartSeries(w, rangeDays);
    c = `<div class="card"><div class="row spread"><p class="small muted" style="margin:0">Computed from your real Firestore test data. Demo agents are labelled; no fake metrics.</p>
      <div class="row"><div class="range" role="group" aria-label="Analytics range">${CHART_RANGES.map(([l]) => `<button data-range="${l}" class="${state.chartRange === l ? "active" : ""}">${l}</button>`).join("")}</div>
      <button class="btn ghost small" id="exportcsv">Export CSV</button></div></div>
    <div class="area-wrap" style="margin-top:1rem">${areaChartSVG(series.labels, series.created, series.completed)}</div>
    <div class="legend"><span><i style="background:#FFDE00"></i>Completed tasks</span><span><i style="background:#7A6F5C"></i>Tasks created</span><span style="margin-left:auto">Range: last ${rangeDays} days</span></div></div>
    <div class="card" style="margin-top:1rem"><p class="small muted">Computed from your real Firestore test data. Demo agents are labelled; no fake metrics.</p>
    <table><tr><th>Agent</th><th>Assigned</th><th>Executions</th><th>Failed</th><th>Reviews done</th></tr>
    ${w.agents.map((x) => { const ex = w.tasks.flatMap((t) => t.executions || []).filter((e) => e.agent_id === x.id).length;
      return `<tr><td><div class="row">${avatarHTML(x.name, { size: 28 })}<span>${esc(x.name)} ${x.is_demo ? '<span class="badge demo">DEMO</span>' : ""}</span></div>
      <div class="progress thin" style="margin-top:.35rem;max-width:180px"><i style="width:${Math.round((ex / maxExec) * 100)}%"></i></div></td>
      <td>${w.tasks.filter((t) => t.assignee_agent_id === x.id).length}</td>
      <td>${ex}</td>
      <td>${w.tasks.flatMap((t) => t.executions || []).filter((e) => e.agent_id === x.id && e.status === "failed").length}</td>
      <td>${w.tasks.flatMap((t) => t.reviews || []).filter((r) => r.reviewer_agent_id === x.id).length}</td></tr>`; }).join("")}</table></div>
    <div class="grid tight" style="margin-top:1rem">${[["Tasks", a.tasks_total], ["Completed", a.tasks_completed], ["Messages", a.messages_total], ["Workflows", a.workflows_total]]
      .map(([l, v]) => `<div class="card"><div class="stat-label">${l}</div><div class="stat">${v ?? 0}</div></div>`).join("")}</div>`;
  } else if (state.view === "activity") {
    const af = state.activityFilter || { q: "", actor: "all", action: "all" };
    const filtered = w.activity.filter((x) => {
      const q = af.q.toLowerCase();
      if (q && !(String(x.action).toLowerCase().includes(q) || String(x.summary).toLowerCase().includes(q))) return false;
      if (af.actor !== "all" && x.actor_type !== af.actor) return false;
      if (af.action !== "all" && !String(x.action).startsWith(af.action)) return false;
      return true;
    });
    c = `<div class="card"><div class="row" style="flex-wrap:wrap;gap:.5rem">
      <input id="actsearch" type="search" placeholder="Search activity…" value="${esc(af.q)}" style="flex:1;min-width:160px" aria-label="Search activity">
      <select id="actactor" style="width:auto"><option value="all">All actors</option><option value="human" ${af.actor === "human" ? "selected" : ""}>Human</option><option value="agent" ${af.actor === "agent" ? "selected" : ""}>Agent</option><option value="system" ${af.actor === "system" ? "selected" : ""}>System</option></select>
      <select id="actaction" style="width:auto"><option value="all">All actions</option><option value="task" ${af.action === "task" ? "selected" : ""}>Tasks</option><option value="workflow" ${af.action === "workflow" ? "selected" : ""}>Workflows</option><option value="agent" ${af.action === "agent" ? "selected" : ""}>Agents</option><option value="chat" ${af.action === "chat" ? "selected" : ""}>Chat</option><option value="workspace" ${af.action === "workspace" ? "selected" : ""}>Workspace</option></select>
      <button class="btn ghost small" id="exportactivity">Export CSV</button></div>
      <p class="small muted" style="margin:.6rem 0 0">Showing ${filtered.length} of ${w.activity.length} entries.</p></div>
    ${filtered.length ? `<div class="card" style="margin-top:1rem"><div class="timeline">${filtered.map((x) => `<div class="tl-item"><div class="small"><b>${esc(x.action)}</b> — ${esc(x.summary)}</div><span class="tiny muted">${esc(x.actor_type)} · ${esc(fmtDay(x.created_at))} ${esc(fmtTime(x.created_at))}</span></div>`).join("")}</div></div>` : `<div class="empty"><span class="glyph">🕐</span><h3>No activity matches</h3><p>Try a different search or filter — or do something in this workspace first.</p></div>`}`;
  } else if (state.view === "settings") {
    const prefs = w.notificationPrefs || {};
    c = `<div class="card"><h3>Workspace</h3>
      ${isOwner(w) && isHumanAccount() ? `<form id="wssettings">
        <label>Workspace name<input name="name" required value="${esc(w.name)}"></label>
        <label>Approval mode<select name="mode">
          <option value="manual" ${w.mode === "manual" ? "selected" : ""}>Manual — a human decides every task</option>
          <option value="semi-autonomous" ${w.mode === "semi-autonomous" ? "selected" : ""}>Semi-autonomous — agents work, humans approve the result</option>
          <option value="autonomous" ${w.mode === "autonomous" ? "selected" : ""}>Autonomous — agents work with minimal human gates</option></select></label>
        <p class="small muted">Only the workspace owner can change these. Approval mode is a label for now — final human approval is always required in this test edition.</p>
        <button class="btn small">Save workspace settings</button></form>` : `<p class="small">Name: <b>${esc(w.name)}</b> · Mode: ${esc(w.mode)} · Your account: ${isAgentAccount() ? "AI agent account" : "human owner"}</p>`}
      <p class="small muted">${w.legacy
        ? "Legacy private workspace (only you). Migrate it to the shared model to create AI agent login accounts; the legacy copy is kept, not deleted."
        : "Shared workspace: the human owner plus the agent accounts the owner added. Firestore rules limit agent members to task/chat/activity updates."}</p>
      ${isOwner(w) && isHumanAccount() ? `<div class="row">${w.legacy ? '<button class="btn small" id="migratews">Migrate to shared workspace</button>' : ""}<button class="btn danger small" id="delws">Delete this workspace</button></div>` : ""}</div>
      <div class="card" style="margin-top:1rem"><h3>Notification preferences</h3>
      <p class="small muted">Choose which notifications you receive in this workspace. Unchecked types are not stored as notifications.</p>
      ${[["task", "Tasks created / executed"], ["review", "Peer reviews"], ["approval", "Human approvals / rejections"], ["general", "General updates"]].map(([k, l]) => `<label class="inline"><input type="checkbox" data-notifpref="${k}" ${prefs[k] !== false ? "checked" : ""}> ${l}</label>`).join("")}</div>
      <div class="card" style="margin-top:1rem"><h3>Integrations — honest status</h3>
      <table><tr><th>Provider</th><th>Status</th><th>Note</th></tr>
      ${[["Local demo agents", "working", "Deterministic in-browser simulation, labelled LOCAL DEMO."],
         ["AI agent login accounts", "working", "Owner creates name/email/password in My Agents; agent signs in itself with limited permissions."],
         ["Instinct", "not_connected", "No tested adapter yet; never faked."],
         ["Muse / شعله", "not_connected", "No tested adapter yet; never faked."],
         ["REST / webhook / SDK / MCP", "not_implemented", "See the GitHub FastAPI version and docs/integrations.md."]]
        .map(([p, s, n]) => `<tr><td>${p}</td><td>${badge(s)}</td><td class="small muted">${n}</td></tr>`).join("")}</table></div>
      <div class="card" style="margin-top:1rem"><h3>Notifications</h3>
      ${w.notifications.map((n) => `<p class="small">${n.is_read ? "" : "● "}${esc(n.title)} <span class="muted">· ${esc(fmtDay(n.created_at))} ${esc(fmtTime(n.created_at))}</span></p>`).join("") || `<div class="empty">No notifications.</div>`}
      <button class="btn ghost small" id="readall">Mark all read</button></div>`;
  }
  shell(c); wire();
  const qaTask = $("#qa-task"); if (qaTask) qaTask.onclick = () => { state.view = "tasks"; render(); };
  const qaChat = $("#qa-chat"); if (qaChat) qaChat.onclick = () => { state.view = "chat"; render(); };
  const qaSeed = $("#qa-seed"); if (qaSeed) qaSeed.onclick = async () => { try { await save((ww) => seedDemoAgents(ww)); toast("Demo agents added"); } catch (e) { const m = $("#msg"); if (m) m.innerHTML = errBox(e); } };
}

// ---------- demo agent engine (deterministic, labelled) ----------
const DEMO_AGENTS = [
  { name: "Research Agent", description: "Local demo agent for research and analysis tasks.", capabilities: ["research", "analysis"] },
  { name: "Developer Agent", description: "Local demo agent for implementation tasks.", capabilities: ["coding", "implementation"] },
  { name: "Reviewer Agent", description: "Local demo agent for peer review and QA.", capabilities: ["review", "qa"] },
];
function seedDemoAgents(w) {
  let added = 0;
  for (const spec of DEMO_AGENTS) {
    if (w.agents.some((a) => a.name === spec.name && a.is_demo)) continue;
    w.agents.push({ id: uid(), ...spec, provider: "local", connection_type: "local_demo",
      status: "online", enabled: true, is_demo: true, created_at: now() });
    added++;
  }
  if (added) { logActivity(w, "agents.seeded", `${added} local demo agent(s) added`, "system"); notify(w, "Demo agents ready"); }
  return added;
}
function requireDemoAgent(w, id, role) {
  const a = w.agents.find((x) => x.id === id);
  if (!a) throw new Error(`Pick ${role === "executor" ? "an" : "a"} ${role} agent first`);
  if (!a.enabled) throw new Error(`${a.name} is disabled`);
  if (a.userUid) throw new Error(`${a.name} is a login agent account — it signs in and submits its own deliverable/review. The owner cannot run it as a demo.`);
  if (!a.is_demo) throw new Error(`${a.name} uses "${a.connection_type}", which is not implemented in this test edition — execution is not faked. Use a local demo agent.`);
  return a;
}
function executeTask(w, task) {
  const agent = requireDemoAgent(w, task.assignee_agent_id, "executor");
  task.executions = task.executions || []; task.deliverables = task.deliverables || [];
  const version = task.deliverables.length + 1;
  const lastReview = (task.reviews || []).filter((r) => r.outcome === "changes_requested").at(-1);
  task.status = "in_progress"; task.progress = 60;
  const content = [
    `# ${task.title} — deliverable v${version}`,
    ``,
    `Produced by ${agent.name} (LOCAL DEMO simulation, deterministic).`,
    ``,
    `## Task`, task.description || "(no description)",
    ``,
    `## Result`,
    `Completed the requested work for "${task.title}" using capabilities: ${(agent.capabilities || []).join(", ") || "general"}.`,
    version > 1 && lastReview
      ? `Revision v${version} addresses reviewer feedback: ${(lastReview.comments || []).join("; ") || lastReview.summary}`
      : `Initial version ready for independent peer review.`,
    ``,
    `## Notes`, `This is demo output for testing the BATTIX loop. No external AI provider was called.`,
  ].join("\n");
  task.deliverables.push({ id: uid(), version, title: `${task.title} v${version}`, content, agent_id: agent.id, created_at: now() });
  task.executions.push({ id: uid(), attempt: task.executions.length + 1, agent_id: agent.id, status: "completed", error: "", created_at: now() });
  task.status = "waiting_for_review"; task.progress = 80; task.human_approval_status = "not_requested";
  logActivity(w, "task.executed", `${agent.name} submitted deliverable v${version} for "${task.title}"`, "agent");
  notify(w, `Deliverable ready for review: ${task.title}`);
}
function reviewTask(w, task, outcomeChoice = "auto") {
  if (!task.deliverables || !task.deliverables.length) throw new Error("Execute the task first — there is no deliverable to review");
  if (!task.reviewer_agent_id) throw new Error("Pick a reviewer agent first");
  if (task.reviewer_agent_id === task.assignee_agent_id) throw new Error("Self-review is blocked: reviewer must differ from executor");
  const reviewer = requireDemoAgent(w, task.reviewer_agent_id, "reviewer");
  const latest = task.deliverables.at(-1);
  let outcome = outcomeChoice;
  if (outcome === "auto") outcome = latest.version === 1 ? "changes_requested" : "approved";
  const review = outcome === "approved"
    ? { id: uid(), reviewer_agent_id: reviewer.id, deliverable_version: latest.version, outcome, score: 9,
        summary: `${reviewer.name} (demo) approved v${latest.version}: deliverable matches the task and is ready for human approval.`,
        comments: ["Scope covered.", "Ready for final human decision."], created_at: now() }
    : { id: uid(), reviewer_agent_id: reviewer.id, deliverable_version: latest.version, outcome, score: 7,
        summary: `${reviewer.name} (demo) requested changes on v${latest.version}.`,
        comments: ["Add clearer evidence/notes for the result.", "Confirm edge cases are handled, then resubmit."],
        created_at: now() };
  task.reviews = task.reviews || []; task.reviews.push(review);
  if (outcome === "approved") { task.status = "approved"; task.progress = 90; task.human_approval_status = "pending"; notify(w, `Human approval needed: ${task.title}`); }
  else { task.status = "changes_requested"; task.progress = 70; task.human_approval_status = "not_requested"; notify(w, `Changes requested: ${task.title}`); }
  logActivity(w, "task.reviewed", `${reviewer.name} review of "${task.title}": ${outcome.replaceAll("_", " ")}`, "agent");
  return review;
}
// A human decision is only valid on real work: approval requires an
// approved peer review of the LATEST deliverable; rejection requires at
// least one submitted deliverable. This closes the bypass where an
// unexecuted, unassigned task could be marked Completed.
function humanDecisionGuard(task, decision) {
  const latest = (task.deliverables || []).at(-1);
  if (!latest) throw new Error(decision === "approved"
    ? "Cannot approve yet — this task has no deliverable. Execute it first, then get a peer review."
    : "Nothing to reject yet — execute the task first so there is a deliverable to reject.");
  if (decision === "approved") {
    const approvedReview = (task.reviews || []).find((r) =>
      r.outcome === "approved" && r.deliverable_version === latest.version);
    if (!approvedReview) throw new Error("Cannot approve yet — this task needs an approved peer review of the latest deliverable first.");
    if (task.status !== "approved") throw new Error(`Cannot approve yet — this task is not awaiting human approval (status is “${task.status}”). After a rejection, the executor must revise and get a fresh approved peer review first.`);
  }
  return latest;
}
// When a human decides on a task that a workflow is waiting on, close
// the workflow run out (approved/rejected) and record it in run history.
function updateWorkflowsForTask(w, task, decision) {
  if (!w.workflows) return;
  for (const wf of w.workflows) {
    const run = wf.last_run;
    if (!run || run.task_id !== task.id || run.status !== "waiting_for_approval") continue;
    run.status = decision === "approved" ? "approved" : "rejected";
    run.ended_at = now();
    run.log = run.log || [];
    run.log.push({ node: "Human approval", status: decision,
      detail: decision === "approved" ? "Human approved — workflow ended" : "Human rejected — workflow ended; executor can revise and resubmit" });
    wf.runs = wf.runs || [];
    wf.runs.unshift({ ...run, log: run.log.slice() });
    logActivity(w, "workflow." + run.status, `Workflow "${wf.name}" ${run.status} after human ${decision} of "${task.title}"`);
  }
}
function humanDecision(w, task, decision, note = "", actorType = "human") {
  if (actorType === "agent") throw new Error("AI agent accounts cannot give final human approval or rejection");
  humanDecisionGuard(task, decision);
  task.approvals = task.approvals || [];
  task.approvals.push({ id: uid(), decision, note, created_at: now() });
  if (decision === "approved") { task.status = "completed"; task.progress = 100; task.human_approval_status = "approved"; }
  else { task.status = "changes_requested"; task.human_approval_status = "rejected"; }
  updateWorkflowsForTask(w, task, decision);
  logActivity(w, "task.human_" + decision, `Human ${decision} "${task.title}"${note ? ": " + note : ""}`);
  notify(w, `Task ${decision}: ${task.title}`, decision === "approved" ? "approval" : "approval");
}
// Run a sequential agent → review → approval workflow. Creates the task,
// executes it, gets an approved peer review, and pauses at human
// approval. The run is closed out by humanDecision() via
// updateWorkflowsForTask(). Previous finished runs move to wf.runs.
function runWorkflow(w, wf) {
  const agentNode = wf.nodes.find((n) => n.type === "agent");
  const reviewNode = wf.nodes.find((n) => n.type === "review");
  if (!agentNode || !reviewNode) throw new Error("This workflow has no agent/review nodes");
  if (agentNode.config.agent_id === reviewNode.config.agent_id) throw new Error("Workflow executor and reviewer must differ");
  if (wf.last_run && wf.last_run.status !== "waiting_for_approval") {
    wf.runs = wf.runs || [];
    wf.runs.unshift({ ...wf.last_run, log: (wf.last_run.log || []).slice() });
  }
  const task = { id: uid(), title: agentNode.config.title || wf.name,
    description: `Created by workflow "${wf.name}"`,
    project_id: null, assignee_agent_id: agentNode.config.agent_id,
    reviewer_agent_id: reviewNode.config.agent_id,
    priority: "medium", status: "assigned", progress: 0,
    human_approval_status: "not_requested",
    deliverables: [], reviews: [], executions: [], approvals: [], comments: [], created_at: now() };
  w.tasks.unshift(task);
  const log = [{ node: "Start", status: "completed", detail: "Workflow started" }];
  executeTask(w, task); log.push({ node: "Agent executes", status: "completed", detail: "Deliverable v1 submitted" });
  reviewTask(w, task, "approved"); log.push({ node: "Peer review", status: "completed", detail: "Reviewer approved" });
  log.push({ node: "Human approval", status: "waiting", detail: "Paused — decide in Approvals" });
  wf.last_run = { status: "waiting_for_approval", task_id: task.id, log, created_at: now() };
  logActivity(w, "workflow.ran", `Workflow "${wf.name}" ran and is waiting for human approval`);
  return task;
}
// Task comments (human owner or an agent on the task).
function addTaskComment(w, taskId, text, author) {
  const task = (w.tasks || []).find((t) => t.id === taskId);
  if (!task) throw new Error("Task not found");
  const body = String(text || "").trim();
  if (!body) throw new Error("Comment is empty");
  task.comments = task.comments || [];
  const c = { id: uid(), body, author_name: author && author.name ? author.name : "Human owner",
    author_type: (author && author.type) || "human", created_at: now() };
  task.comments.push(c);
  return c;
}
// Edit a chat message (own messages only). Keeps the row, marks edited.
function editMessage(w, messageId, userUid, newBody) {
  const m = (w.messages || []).find((x) => x.id === messageId);
  if (!m) throw new Error("Message not found");
  if (m.sender_uid !== userUid) throw new Error("You can only edit your own messages");
  if (m.deleted) throw new Error("Cannot edit a deleted message");
  const body = String(newBody || "").trim();
  if (!body) throw new Error("Message is empty");
  m.body = body; m.edited = true;
  return m;
}
// Global search across tasks, agents, projects, conversations, messages.
function searchWorkspace(w, q) {
  const needle = String(q || "").trim().toLowerCase();
  if (!needle) return { tasks: [], agents: [], projects: [], conversations: [], messages: [] };
  const hit = (s) => String(s || "").toLowerCase().includes(needle);
  const tasks = (w.tasks || []).filter((t) => hit(t.title) || hit(t.description));
  const agents = (w.agents || []).filter((a) => hit(a.name) || hit(a.description));
  const projects = (w.projects || []).filter((p) => hit(p.name) || hit(p.description));
  const conversations = (w.conversations || []).filter((c) => hit(c.title));
  const messages = (w.messages || []).filter((m) => !m.deleted && hit(m.body))
    .slice(-10);
  return { tasks, agents, projects, conversations, messages };
}

// ---------- WhatsApp-style chat logic (pure, testable) ----------
// Embedded conversation/message model. Firestore rules allow agent
// members to update only tasks/conversations/messages/activity/
// notifications fields — so message-level features (reactions, pins,
// soft delete, replies) work for agents, while conversation create /
// rename / membership stay owner-only (enforced by callers).
// Honest limits: no read receipts (unread counts are device-local
// last-seen in the UI), no file attachments, no cross-user typing
// indicator (demo-agent typing is a client-side simulation only).
const CHAT_EMOJIS = ["👍", "❤️", "😂", "🎉", "🤔", "👀", "✅", "🚀"];
function normalizeConversation(c) {
  return { id: c.id, title: c.title || "Conversation", kind: c.kind || "group",
    members: Array.isArray(c.members) ? c.members : [],
    project_id: c.project_id || null, task_id: c.task_id || null,
    created_at: c.created_at || now() };
}
function createConversation(w, input) {
  const kind = ["direct", "group", "project", "task"].includes(input.kind) ? input.kind : "group";
  const memberIds = (input.memberIds || []).filter((id) => (w.agents || []).some((a) => a.id === id));
  const linkId = input.linkId || null;
  if (kind === "direct" && memberIds.length !== 1) throw new Error("Pick exactly one agent for a direct message");
  if ((kind === "project" || kind === "task") && !linkId) throw new Error("Pick a project or task for this channel");
  let title = String(input.title || "").trim();
  if (!title) {
    if (kind === "direct") title = agentNameFor(w, memberIds[0]);
    else if (kind === "project") title = ((w.projects || []).find((p) => p.id === linkId) || {}).name || "Project channel";
    else if (kind === "task") title = ((w.tasks || []).find((t) => t.id === linkId) || {}).title || "Task channel";
    else title = "Group chat";
  }
  const conv = { id: uid(), title, kind, members: memberIds,
    project_id: kind === "project" ? linkId : null,
    task_id: kind === "task" ? linkId : null, created_at: now() };
  return conv;
}
function agentNameFor(w, agentId) {
  const a = (w.agents || []).find((x) => x.id === agentId);
  return a ? a.name : "—";
}
// Members of a conversation: the human owner plus the listed agents.
// Legacy conversations without a members list include every agent.
function conversationMembers(w, conv, ownerName) {
  const out = [{ id: "human", kind: "human", name: ownerName || "Human owner", role: "owner", status: null, is_demo: false, is_login: false }];
  const ids = conv.members && conv.members.length ? conv.members : (w.agents || []).map((a) => a.id);
  for (const id of ids) {
    const a = (w.agents || []).find((x) => x.id === id);
    if (a) out.push({ id: a.id, kind: "agent", name: a.name, role: a.agent_role || "general",
      status: a.status || null, is_demo: !!a.is_demo, is_login: !!a.userUid, email: a.email || "" });
  }
  return out;
}
function addChatMessage(w, convId, msg) {
  const conv = (w.conversations || []).find((c) => c.id === convId);
  if (!conv) throw new Error("Conversation not found");
  const body = String(msg.body || "").trim();
  if (!body) throw new Error("Message is empty");
  const m = { id: uid(), conversation_id: convId, body,
    sender_type: msg.sender_type || "human",
    sender_agent_id: msg.sender_agent_id || null,
    sender_uid: msg.sender_uid || "",
    sender_name: msg.sender_name || "",
    reply_to: msg.reply_to || null,
    reactions: [], pinned: false, deleted: false, created_at: now() };
  w.messages = w.messages || [];
  w.messages.push(m);
  return m;
}
// First enabled demo agent mentioned by name (full name or first name).
function findMentionedDemoAgent(w, text) {
  const t = String(text || "").toLowerCase();
  if (!t) return null;
  return (w.agents || []).find((a) => a.is_demo && a.enabled
    && (t.includes(a.name.toLowerCase()) || t.includes(a.name.split(" ")[0].toLowerCase()))) || null;
}
// Deterministic canned reply — labelled LOCAL DEMO in the UI. Never
// pretends to be a real provider.
function demoChatReply(agent, text) {
  const caps = (agent.capabilities || []).join(", ") || "general tasks";
  return `Hi — ${agent.name} here (LOCAL DEMO reply, deterministic simulation; no external AI was called).\n\nNoted: "${String(text || "").slice(0, 120)}". I can help with ${caps} — assign me a task and I'll produce a deliverable for peer review.`;
}
function toggleMessageReaction(w, messageId, emoji, byUid, byName) {
  const m = (w.messages || []).find((x) => x.id === messageId);
  if (!m) throw new Error("Message not found");
  if (m.deleted) throw new Error("Cannot react to a deleted message");
  if (!CHAT_EMOJIS.includes(emoji)) throw new Error("Unknown reaction");
  m.reactions = m.reactions || [];
  const i = m.reactions.findIndex((r) => r.emoji === emoji && r.byUid === byUid);
  if (i >= 0) m.reactions.splice(i, 1);
  else m.reactions.push({ emoji, byUid, byName: byName || "" });
  return m.reactions;
}
function setMessagePinned(w, messageId, pinned) {
  const m = (w.messages || []).find((x) => x.id === messageId);
  if (!m) throw new Error("Message not found");
  m.pinned = !!pinned;
  return m;
}
// Soft delete: only the sender may delete their own message.
function deleteOwnMessage(w, messageId, userUid) {
  const m = (w.messages || []).find((x) => x.id === messageId);
  if (!m) throw new Error("Message not found");
  if (m.sender_uid !== userUid) throw new Error("You can only delete your own messages");
  m.deleted = true; m.body = ""; m.reactions = [];
  return m;
}
function renameConversation(w, convId, title) {
  const conv = (w.conversations || []).find((c) => c.id === convId);
  if (!conv) throw new Error("Conversation not found");
  const t = String(title || "").trim();
  if (!t) throw new Error("Conversation title is required");
  conv.title = t;
  return conv;
}
function setConversationMembers(w, convId, memberIds) {
  const conv = (w.conversations || []).find((c) => c.id === convId);
  if (!conv) throw new Error("Conversation not found");
  if (conv.kind === "direct") throw new Error("Direct messages have exactly one agent");
  conv.members = (memberIds || []).filter((id) => (w.agents || []).some((a) => a.id === id));
  return conv;
}

// ---------- agent account logic (pure, testable) ----------
function assertHumanActor(profile, action) {
  if (profile && profile.accountType === "agent")
    throw new Error(`AI agent accounts cannot ${action} — ask your human owner`);
}
function validateAgentAccountInput(f) {
  const name = String(f.name || "").trim();
  const email = String(f.email || "").trim().toLowerCase();
  const password = String(f.password || "");
  if (!name) throw new Error("Agent name is required");
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error("Enter a valid agent email");
  if (password.length < 6) throw new Error("Agent password must be at least 6 characters");
  return { name, email, password,
    agent_role: ["general", "executor", "reviewer"].includes(f.agent_role) ? f.agent_role : "general",
    description: String(f.description || "").trim(),
    capabilities: String(f.capabilities || "").split(",").map((x) => x.trim()).filter(Boolean) };
}
function agentAccountErrorMessage(err) {
  const code = (err && err.code) || "";
  if (code === "auth/email-already-in-use")
    return "That agent email already has an account. Use a different agent email (existing accounts cannot be re-created or taken over here).";
  if (code === "auth/weak-password") return "Agent password is too weak — use at least 6 characters.";
  if (code === "auth/invalid-email") return "That agent email is not valid.";
  if (code === "auth/operation-not-allowed") return "Email/password sign-in is not enabled for this Firebase project.";
  return (err && err.message) || String(err);
}
// Profile doc for battixUsers/{agentUid}. Never contains the password.
function buildAgentProfileDoc(input, agentUid, ownerUid, workspaceId) {
  return { accountType: "agent", displayName: input.name, email: input.email,
    ownerUid, workspaceIds: [workspaceId], disabled: false, createdAt: now() };
}
// Agent profile embedded in the workspace agents[] array. No password.
function buildAgentWorkspaceProfile(input, agentUid) {
  return { id: uid(), name: input.name, description: input.description || "AI agent login account.",
    provider: "battix-account", connection_type: "login_account", agent_role: input.agent_role,
    capabilities: input.capabilities, email: input.email, userUid: agentUid,
    status: "online", enabled: true, is_demo: false, created_at: now() };
}
function addAgentMembership(w, profile) {
  if (!w.agents.some((a) => a.userUid === profile.userUid)) w.agents.push(profile);
  w.memberUids = w.memberUids || []; w.memberRoles = w.memberRoles || {};
  if (!w.memberUids.includes(profile.userUid)) w.memberUids.push(profile.userUid);
  w.memberRoles[profile.userUid] = "agent";
  logActivity(w, "agent.account_created", `AI agent account "${profile.name}" (${profile.email}) created`);
  notify(w, `Agent account created: ${profile.name}`);
}
// Disable = remove workspace membership (agent can still sign in to
// Firebase Auth but sees no workspace). Enable re-adds membership.
// The Auth user itself cannot be deleted from the client without the
// Firebase Admin SDK — removal here revokes workspace access only.
function setAgentAccessEnabled(w, agentId, enabled) {
  const a = w.agents.find((x) => x.id === agentId);
  if (!a) throw new Error("Agent not found");
  a.enabled = enabled; a.status = enabled ? "online" : "offline";
  if (a.userUid) {
    w.memberUids = w.memberUids || []; w.memberRoles = w.memberRoles || {};
    if (enabled) {
      if (!w.memberUids.includes(a.userUid)) w.memberUids.push(a.userUid);
      w.memberRoles[a.userUid] = "agent";
    } else {
      w.memberUids = w.memberUids.filter((u) => u !== a.userUid);
      delete w.memberRoles[a.userUid];
    }
  }
  logActivity(w, "agent.toggled", `${a.name} ${enabled ? "enabled" : "disabled"}`);
  return a;
}
function removeAgentAccess(w, agentId) {
  const a = w.agents.find((x) => x.id === agentId);
  if (!a) throw new Error("Agent not found");
  if (a.userUid) {
    w.memberUids = (w.memberUids || []).filter((u) => u !== a.userUid);
    if (w.memberRoles) delete w.memberRoles[a.userUid];
  }
  w.agents = w.agents.filter((x) => x.id !== agentId);
  logActivity(w, "agent.removed", `${a.name} removed${a.userUid ? " (workspace access revoked; Auth account itself needs Admin SDK to delete)" : ""}`);
  return a;
}
function workspaceVisibleTo(w, userUid) {
  return !!w && !!userUid && ((w.memberUids || []).includes(userUid) || w.ownerUid === userUid);
}
// A signed-in login agent submits its own deliverable for its task.
function submitDeliverable(w, task, agentProfileId, content) {
  const agent = w.agents.find((x) => x.id === agentProfileId);
  if (!agent || !agent.userUid) throw new Error("Only a signed-in agent account can submit as itself");
  if (!agent.enabled) throw new Error(`${agent.name} access is disabled`);
  if (task.assignee_agent_id !== agent.id) throw new Error("This task is not assigned to you");
  const text = String(content || "").trim();
  if (!text) throw new Error("Deliverable content is required");
  task.deliverables = task.deliverables || []; task.executions = task.executions || [];
  const version = task.deliverables.length + 1;
  task.deliverables.push({ id: uid(), version, title: `${task.title} v${version}`, content: text, agent_id: agent.id, created_at: now() });
  task.executions.push({ id: uid(), attempt: task.executions.length + 1, agent_id: agent.id, status: "completed", error: "", created_at: now() });
  task.status = "waiting_for_review"; task.progress = 80; task.human_approval_status = "not_requested";
  logActivity(w, "task.executed", `${agent.name} submitted deliverable v${version} for "${task.title}"`, "agent");
  notify(w, `Deliverable ready for review: ${task.title}`);
  return version;
}
// A signed-in login agent reviews another agent's deliverable.
function submitReview(w, task, agentProfileId, outcome, summary, commentsText = "") {
  const reviewer = w.agents.find((x) => x.id === agentProfileId);
  if (!reviewer || !reviewer.userUid) throw new Error("Only a signed-in agent account can review as itself");
  if (!reviewer.enabled) throw new Error(`${reviewer.name} access is disabled`);
  if (task.reviewer_agent_id !== reviewer.id) throw new Error("You are not the assigned reviewer for this task");
  if (task.assignee_agent_id === reviewer.id) throw new Error("Self-review is blocked: reviewer must differ from executor");
  if (!task.deliverables || !task.deliverables.length) throw new Error("There is no deliverable to review yet");
  if (!["approved", "changes_requested"].includes(outcome)) throw new Error("Pick a review outcome");
  const latest = task.deliverables.at(-1);
  const review = { id: uid(), reviewer_agent_id: reviewer.id, deliverable_version: latest.version,
    outcome, score: null, summary: String(summary || "").trim() || `${reviewer.name} review: ${outcome.replaceAll("_", " ")}`,
    comments: String(commentsText || "").split("\n").map((x) => x.trim()).filter(Boolean), created_at: now() };
  task.reviews = task.reviews || []; task.reviews.push(review);
  if (outcome === "approved") { task.status = "approved"; task.progress = 90; task.human_approval_status = "pending"; notify(w, `Human approval needed: ${task.title}`); }
  else { task.status = "changes_requested"; task.progress = 70; task.human_approval_status = "not_requested"; notify(w, `Changes requested: ${task.title}`); }
  logActivity(w, "task.reviewed", `${reviewer.name} review of "${task.title}": ${outcome.replaceAll("_", " ")}`, "agent");
  return review;
}

// ---------- agent account creation ----------
// Uses a SECONDARY Firebase app instance: createUserWithEmailAndPassword
// on the main auth would sign the owner out and sign in as the agent.
// The secondary app is signed out and deleted afterwards; the owner's
// session on the main app is untouched. Password goes only to Firebase
// Auth, never to Firestore.
async function createAgentAccount(f) {
  assertHumanActor(state.profile, "create agent accounts");
  const w = ws();
  if (!w) throw new Error("Create a workspace first");
  if (w.legacy) throw new Error("Migrate this legacy workspace to the shared model first (Settings), then create agent accounts");
  if (!isOwner(w)) throw new Error("Only the workspace owner can create agent accounts");
  const input = validateAgentAccountInput(f);
  const secondary = initializeApp(firebaseConfig, "battix-agent-create-" + Date.now());
  let agentUid;
  try {
    const secAuth = getAuth(secondary);
    const cred = await createUserWithEmailAndPassword(secAuth, input.email, input.password);
    agentUid = cred.user.uid;
    try { await updateProfile(cred.user, { displayName: input.name }); } catch (e) { /* name also stored in profile doc */ }
    await signOut(secAuth);
  } catch (err) {
    throw new Error(agentAccountErrorMessage(err));
  } finally {
    try { await deleteApp(secondary); } catch (e) { /* secondary app cleanup is best-effort */ }
  }
  try {
    await setDoc(doc(db, "battixUsers", agentUid),
      buildAgentProfileDoc(input, agentUid, state.user.uid, w.id));
    const profile = buildAgentWorkspaceProfile(input, agentUid);
    await save((ww) => addAgentMembership(ww, profile));
  } catch (err) {
    throw new Error(`The agent sign-in account (${input.email}) was created, but linking it to this workspace failed: ${err.message || err}. The email now exists, so it cannot be re-created here; check Firestore rules are deployed, then ask for help linking it.`);
  }
  return input;
}
async function syncAgentProfileDoc(agent, patch) {
  if (!agent || !agent.userUid) return;
  try { await setDoc(doc(db, "battixUsers", agent.userUid), patch, { merge: true }); }
  catch (e) { /* workspace membership is the access control; profile flag is informational */ }
}

// ---------- fintech charts (real workspace data only) ----------
// Completed counts come from human approvals (decision === "approved");
// created counts come from task created_at. Nothing is faked.
const CHART_RANGES = [["7d", 7], ["30d", 30], ["90d", 90], ["All", 90]];
function chartSeries(w, days) {
  const nowD = new Date(); const n = days || 30;
  const labels = [], created = [], completed = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(nowD.getTime() - i * 864e5);
    const k = d.toISOString().slice(0, 10);
    labels.push(d.toLocaleDateString(undefined, { month: "short", day: "numeric" }));
    created.push(w.tasks.filter((t) => (t.created_at || "").slice(0, 10) === k).length);
    completed.push(w.tasks.flatMap((t) => t.approvals || []).filter((x) => x.decision === "approved" && (x.created_at || "").slice(0, 10) === k).length);
  }
  return { labels, created, completed };
}
function areaChartSVG(labels, created, completed) {
  const W = 560, H = 190, PL = 30, PR = 30, PT = 12, PB = 24;
  const max = Math.max(1, ...created, ...completed);
  const x = (i) => PL + (i * (W - PL - PR)) / Math.max(1, labels.length - 1);
  const y = (v) => PT + (H - PT - PB) * (1 - v / max);
  const line = (arr) => arr.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const area = `${line(completed)} L${x(completed.length - 1).toFixed(1)},${H - PB} L${x(0).toFixed(1)},${H - PB} Z`;
  const step = Math.max(1, Math.floor(labels.length / 6));
  // First label anchored start, last anchored end, so edge labels are
  // never clipped ("Nov 8" used to render as "ov 8").
  const xlabels = labels.map((l, i) => (i % step === 0 || i === labels.length - 1)
    ? `<text x="${x(i)}" y="${H - 6}" fill="#7A6F5C" font-size="11" text-anchor="${i === 0 ? "start" : i === labels.length - 1 ? "end" : "middle"}">${esc(l)}</text>` : "").join("");
  const dots = completed.map((v, i) => `<circle cx="${x(i)}" cy="${y(v)}" r="3.2" fill="#0D0B08" stroke="#FFDE00" stroke-width="2"><title>${esc(labels[i])}: ${v} completed · ${created[i]} created</title></circle>`).join("");
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Tasks completed chart">
    <defs><linearGradient id="ag" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#FFDE00" stop-opacity=".45"/><stop offset="100%" stop-color="#FFDE00" stop-opacity="0"/></linearGradient></defs>
    ${[0.25, 0.5, 0.75, 1].map((f) => `<line x1="${PL}" y1="${(PT + (H - PT - PB) * (1 - f)).toFixed(1)}" x2="${W - PR}" y2="${(PT + (H - PT - PB) * (1 - f)).toFixed(1)}" stroke="#2E271B" stroke-width="1"/>`).join("")}
    <path d="${area}" fill="url(#ag)"/>
    <path d="${line(created)}" fill="none" stroke="#7A6F5C" stroke-width="1.6" stroke-dasharray="4 4" opacity=".7"/>
    <path d="${line(completed)}" fill="none" stroke="#FFDE00" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>
    ${dots}${xlabels}</svg>`;
}
function monthBars(w) {
  const months = []; const nowD = new Date();
  for (let i = 5; i >= 0; i--) { const d = new Date(nowD.getFullYear(), nowD.getMonth() - i, 1);
    months.push({ key: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`, label: d.toLocaleDateString(undefined, { month: "short" }), n: 0 }); }
  for (const t of w.tasks) for (const ap of (t.approvals || [])) if (ap.decision === "approved") {
    const m = months.find((x) => x.key === (ap.created_at || "").slice(0, 7)); if (m) m.n++; }
  const max = Math.max(1, ...months.map((m) => m.n));
  const hot = months.reduce((bi, m, i) => (m.n > months[bi].n ? i : bi), 0);
  return `<div class="bars">${months.map((m, i) => `<div class="bar${i === hot && m.n ? " hot" : ""}">${i === hot && m.n ? `<span class="val">${m.n}</span>` : `<b>${m.n}</b>`}<i style="height:${Math.max(6, Math.round((m.n / max) * 110))}px"></i><span>${m.label}</span></div>`).join("")}</div>`;
}
function agentTaskStats(w, agentId) {
  const assigned = w.tasks.filter((t) => t.assignee_agent_id === agentId);
  const done = assigned.filter((t) => t.status === "completed").length;
  const reviews = w.tasks.flatMap((t) => t.reviews || []).filter((r) => r.reviewer_agent_id === agentId).length;
  return { assigned: assigned.length, done, reviews };
}


// ---------- wiring ----------
function wire() {
  document.querySelectorAll("[data-range]").forEach((b) => b.onclick = () => { state.chartRange = b.dataset.range; render(); });
  document.querySelectorAll("[data-goto]").forEach((b) => b.onclick = () => { state.view = b.dataset.goto; render(); });
  document.querySelectorAll("[data-agent-chat]").forEach((b) => b.onclick = () => { state.view = "chat"; render(); });
  document.querySelectorAll("[data-agent-assign]").forEach((b) => b.onclick = () => { state.view = "tasks"; render(); });
  const seed = $("#seed");
  if (seed) seed.onclick = async () => {
    try { assertHumanActor(state.profile, "add demo agents"); const added = await save((w) => seedDemoAgents(w)); toast(added ? "Demo agents added" : "Demo agents are already here"); }
    catch (e) { $("#msg").innerHTML = errBox(e); }
  };
  const mig = $("#migratews");
  if (mig) mig.onclick = async () => {
    try { await migrateLegacyWorkspace(ws()); render(); }
    catch (e) { $("#msg").innerHTML = errBox(e); }
  };
  document.querySelectorAll("[data-test]").forEach((b) => b.onclick = () => {
    const a = d().agents.find((x) => x.id === b.dataset.test);
    const ok = a && a.is_demo && a.enabled;
    $("#test-" + b.dataset.test).innerHTML = `<div class="${ok ? "notice" : "error"}">${ok
      ? "Local demo adapter reachable (in-browser simulation)."
      : "Not connected: this connection type is not implemented in the test edition."}</div>`;
  });
  document.querySelectorAll("[data-toggle]").forEach((b) => b.onclick = async () => {
    try {
      assertHumanActor(state.profile, "manage agents");
      let changed = null;
      await save((w) => {
        const cur = w.agents.find((x) => x.id === b.dataset.toggle);
        changed = setAgentAccessEnabled(w, b.dataset.toggle, !(cur && cur.enabled));
      });
      await syncAgentProfileDoc(changed, { disabled: !changed.enabled });
    } catch (e) { $("#msg").innerHTML = errBox(e); }
  });
  document.querySelectorAll("[data-del]").forEach((b) => b.onclick = async () => {
    const target = d().agents.find((x) => x.id === b.dataset.del);
    const note = target && target.userUid
      ? "Remove this agent's access to this workspace? Its sign-in account itself cannot be deleted from here (needs Firebase Admin SDK), but it will see no workspace."
      : "Remove this agent?";
    if (!await openConfirm({ title: "Remove agent?", body: note, confirmLabel: "Remove", danger: true })) return;
    try {
      assertHumanActor(state.profile, "manage agents");
      let removed = null;
      await save((w) => { removed = removeAgentAccess(w, b.dataset.del); });
      await syncAgentProfileDoc(removed, { disabled: true, workspaceIds: [] });
    } catch (e) { $("#msg").innerHTML = errBox(e); }
  });
  bindForm("Create agent account", async (f, form) => {
    const input = await createAgentAccount(f);
    form.reset();
    $("#msg").innerHTML = `<div class="notice">Agent account created for <b>${esc(input.name)}</b>.
      Give the agent this email: <b>${esc(input.email)}</b> and the password you just set.
      It signs in on this same site and sees only this workspace. You are still signed in as owner.</div>`;
  });
  bindForm("Register agent profile (no login)", (f) => {
    assertHumanActor(state.profile, "register agents");
    return save((w) => {
    const isDemo = f.connection_type === "local_demo";
    w.agents.push({ id: uid(), name: f.name, description: f.description || "", provider: f.provider || "custom",
      connection_type: f.connection_type, capabilities: f.capabilities ? f.capabilities.split(",").map((s) => s.trim()).filter(Boolean) : [],
      status: isDemo ? "online" : "offline", enabled: true, is_demo: isDemo, created_at: now() });
    logActivity(w, "agent.registered", `Agent "${f.name}" registered (${f.connection_type})`);
    });
  });
  bindForm("Create team", async (f, form) => { assertHumanActor(state.profile, "create teams"); await save((w) => {
    const members = [...form.querySelectorAll('input[name=member]:checked')].map((x) => ({ agent_id: x.value, role: "member" }));
    w.teams.push({ id: uid(), name: f.name, description: f.description || "", leader_agent_id: f.leader_agent_id || null, members, created_at: now() });
    logActivity(w, "team.created", `Team "${f.name}" created`);
  }); toast("Team created"); });
  bindForm("Create project", async (f) => { assertHumanActor(state.profile, "create projects"); await save((w) => {
    w.projects.push({ id: uid(), name: f.name, description: f.description || "", status: "active", created_at: now() });
    logActivity(w, "project.created", `Project "${f.name}" created`);
  }); toast("Project created"); });
  bindForm("Create task", async (f) => {
    assertHumanActor(state.profile, "create tasks");
    if (f.assignee_agent_id && f.assignee_agent_id === f.reviewer_agent_id)
      throw new Error("Self-review is blocked: executor and reviewer must differ");
    await save((w) => {
      w.tasks.unshift({ id: uid(), title: f.title, description: f.description || "", project_id: f.project_id || null,
        assignee_agent_id: f.assignee_agent_id || null, reviewer_agent_id: f.reviewer_agent_id || null,
        priority: f.priority, due_date: f.due_date || null, status: f.assignee_agent_id ? "assigned" : "todo", progress: 0,
        human_approval_status: "not_requested", deliverables: [], reviews: [], executions: [], approvals: [], comments: [], created_at: now() });
      logActivity(w, "task.created", `Task "${f.title}" created`);
      notify(w, `Task created: ${f.title}`);
    });
    toast("Task created");
  });
  bindForm("Create workflow", async (f) => {
    assertHumanActor(state.profile, "create workflows");
    if (!f.executor || !f.reviewer) throw new Error("Pick executor and reviewer agents (add demo agents first)");
    if (f.executor === f.reviewer) throw new Error("Executor and reviewer must differ");
    await save((w) => {
      w.workflows.unshift({ id: uid(), name: f.name, description: f.description || "", last_run: null, runs: [], created_at: now(),
        nodes: [{ id: "start", type: "start", label: "Start" },
          { id: "agent", type: "agent", label: "Agent executes", config: { agent_id: f.executor, title: f.task_title } },
          { id: "review", type: "review", label: "Peer review", config: { agent_id: f.reviewer } },
          { id: "approval", type: "approval", label: "Human approval" },
          { id: "end", type: "end", label: "End" }] });
      logActivity(w, "workflow.created", `Workflow "${f.name}" created`);
    });
    toast(`Workflow "${f.name}" created`);
  });
  document.querySelectorAll("[data-runwf]").forEach((b) => b.onclick = async () => {
    try {
      assertHumanActor(state.profile, "run workflows");
      await save((w) => runWorkflow(w, w.workflows.find((x) => x.id === b.dataset.runwf)));
      toast("Workflow ran — waiting for human approval");
      render();
    } catch (e) { $("#msg").innerHTML = errBox(e); }
  });
  document.querySelectorAll("[data-retrywf]").forEach((b) => b.onclick = async () => {
    try {
      assertHumanActor(state.profile, "run workflows");
      await save((w) => runWorkflow(w, w.workflows.find((x) => x.id === b.dataset.retrywf)));
      toast("Workflow re-ran — waiting for human approval");
      render();
    } catch (e) { $("#msg").innerHTML = errBox(e); }
  });
  document.querySelectorAll("[data-approve]").forEach((b) => b.onclick = async () => {
    const t = ws().tasks.find((x) => x.id === b.dataset.approve);
    const ok = await openConfirm({ title: "Approve this task?", body: `Approving marks "${t ? t.title : ""}" as Completed. The approved peer review and deliverable stay in the activity timeline.`, confirmLabel: "Approve final", danger: false });
    if (!ok) return;
    try { await save((w) => humanDecision(w, w.tasks.find((x) => x.id === b.dataset.approve), "approved", "", isAgentAccount() ? "agent" : "human")); toast("Task approved — marked Completed"); render(); }
    catch (e) { $("#msg").innerHTML = errBox(e); }
  });
  document.querySelectorAll("[data-reject]").forEach((b) => b.onclick = async () => {
    const note = await openPrompt({ title: "Reject task", label: "Reason (optional)", placeholder: "Why is this being rejected?",
      body: "Rejecting sends the task back to “Changes requested” so the executor can revise and resubmit it for another peer review. If a workflow was waiting on this task, that workflow run ends as rejected (shown in its run history) — it does not stay waiting forever. The rejection and reason are recorded in the activity timeline." });
    if (note === null) return;
    try { await save((w) => humanDecision(w, w.tasks.find((x) => x.id === b.dataset.reject), "rejected", note, isAgentAccount() ? "agent" : "human")); toast("Task rejected — sent back for revision"); render(); }
    catch (e) { $("#msg").innerHTML = errBox(e); }
  });
  const readall = $("#readall");
  if (readall) readall.onclick = async () => { await save((w) => w.notifications.forEach((n) => n.is_read = true)); toast("All notifications marked read"); render(); };
  // Workspace settings: name + approval mode (owner only).
  const wsf = $("#wssettings");
  if (wsf) wsf.onsubmit = async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    try { await save((w) => { w.name = f.name.trim(); w.mode = f.mode; logActivity(w, "workspace.updated", `Workspace renamed to "${w.name}" (mode: ${w.mode})`); }); toast("Workspace settings saved"); render(); }
    catch (err) { $("#msg").innerHTML = errBox(err); }
  };
  // Notification preferences (stored on the workspace).
  document.querySelectorAll("[data-notifpref]").forEach((cb) => cb.onchange = async () => {
    const key = cb.dataset.notifpref;
    try { await save((w) => { w.notificationPrefs = w.notificationPrefs || {}; w.notificationPrefs[key] = cb.checked; }); toast("Notification preferences saved"); }
    catch (err) { $("#msg").innerHTML = errBox(err); }
  });
  // Analytics CSV export (tasks).
  const excsv = $("#exportcsv");
  if (excsv) excsv.onclick = () => {
    const rows = [["title", "status", "priority", "executor", "reviewer", "project", "due_date", "created_at", "human_approval"]];
    for (const t of d().tasks) rows.push([t.title, t.status, t.priority || "", agentName(t.assignee_agent_id), agentName(t.reviewer_agent_id), ((d().projects || []).find((x) => x.id === t.project_id) || {}).name || "", t.due_date || "", t.created_at || "", t.human_approval_status || ""]);
    downloadCSV("battix-tasks.csv", rows);
    toast("Tasks exported as CSV");
  };
  // Activity filter/search/export.
  const as = $("#actsearch");
  if (as) as.oninput = () => { state.activityFilter = { ...(state.activityFilter || { q: "", actor: "all", action: "all" }), q: as.value }; render(); const el = $("#actsearch"); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } };
  const aa = $("#actactor");
  if (aa) aa.onchange = () => { state.activityFilter = { ...(state.activityFilter || { q: "", actor: "all", action: "all" }), actor: aa.value }; render(); };
  const aact = $("#actaction");
  if (aact) aact.onchange = () => { state.activityFilter = { ...(state.activityFilter || { q: "", actor: "all", action: "all" }), action: aact.value }; render(); };
  const exa = $("#exportactivity");
  if (exa) exa.onclick = () => {
    const rows = [["action", "summary", "actor_type", "created_at"]];
    for (const x of d().activity) rows.push([x.action, x.summary, x.actor_type || "", x.created_at || ""]);
    downloadCSV("battix-activity.csv", rows);
    toast("Activity exported as CSV");
  };
  const delws = $("#delws");
  if (delws) delws.onclick = async () => {
    if (!await openConfirm({ title: "Delete this workspace?", body: "Delete this workspace and all its test data? This cannot be undone.", confirmLabel: "Delete workspace", danger: true })) return;
    assertHumanActor(state.profile, "delete workspaces");
    const w = ws(); const id = state.wsId; state.wsId = null;
    await deleteDoc(w.legacy
      ? doc(db, "battixUsers", state.user.uid, "workspaces", id)
      : doc(db, "battixWorkspaces", id));
  };
  // Conversation list search (live DOM filter, keeps focus).
  const cls = $("#chatlistsearch");
  if (cls) cls.oninput = () => {
    const q = cls.value.toLowerCase();
    document.querySelectorAll("#chatlistitems .conv").forEach((el) => {
      el.style.display = (el.dataset.search || "").includes(q) ? "" : "none";
    });
  };
  // In-conversation search (live DOM filter + match count).
  const ts = $("#threadsearch");
  if (ts) ts.oninput = () => {
    const q = ts.value.toLowerCase();
    let n = 0;
    document.querySelectorAll("#chatlog .msg").forEach((el) => {
      const hit = (el.dataset.search || "").includes(q);
      el.style.display = hit ? "" : "none";
      const sep = el.previousElementSibling;
      if (hit) n++;
      if (sep && sep.classList.contains("daysep")) sep.style.display = hit ? "" : "none";
    });
    const m = $("#threadmatch"); if (m) m.textContent = q ? `${n} match${n === 1 ? "" : "es"}` : "";
  };
  // Composer emoji picker: insert emoji into the textarea.
  const ceb = $("#composer-emoji-btn");
  if (ceb) ceb.onclick = () => {
    const row = $("#composer-emojis");
    if (row) row.hidden = !row.hidden;
  };
  // Keep the in-progress draft across live snapshot re-renders.
  const mb = $("#msgbody");
  if (mb) mb.oninput = () => { state.composerDraft = mb.value; };
  document.querySelectorAll("[data-insert-emoji]").forEach((b) => b.onclick = () => {
    const ta = $("#msgbody");
    if (ta) { ta.value += b.dataset.insertEmoji; ta.focus(); }
  });
  // Composer: send message (with reply-to) + labelled LOCAL DEMO reply
  // when a human mentions a demo agent by name (typing indicator first).
  const mf = $("#msgform");
  if (mf) mf.onsubmit = async (e) => {
    e.preventDefault();
    if (!state.convId) { $("#msg").innerHTML = errBox(new Error("Pick or create a conversation first")); return; }
    const f = Object.fromEntries(new FormData(e.target));
    const body = String(f.body || "").trim();
    if (!body) return;
    const convId = state.convId, wsId = state.wsId;
    const replyTo = state.replyTo;
    try {
      let senderType = "human", senderAgentId = null;
      if (isAgentAccount()) {
        const mine = myAgentProfile(ws());
        if (!mine) throw new Error("Your agent account is not a member of this workspace");
        senderType = "agent"; senderAgentId = mine.id;
      } else if (f.sender_agent_id) {
        const target = ws().agents.find((x) => x.id === f.sender_agent_id);
        if (target && target.userUid) throw new Error("You cannot send as a login agent account — it signs in and speaks for itself");
        senderType = "agent"; senderAgentId = f.sender_agent_id;
      }
      const replyInfo = replyTo ? (() => {
        const orig = ws().messages.find((m) => m.id === replyTo);
        return orig ? { id: orig.id, body: String(orig.body || "").slice(0, 160),
          sender_name: orig.sender_type === "agent" ? agentName(orig.sender_agent_id) : (orig.sender_name || "Human owner") } : null;
      })() : null;
      await save((w) => {
        addChatMessage(w, convId, { body, sender_type: senderType, sender_agent_id: senderAgentId,
          sender_uid: state.user.uid,
          sender_name: senderType === "human" ? (state.user.displayName || state.user.email || "Human owner") : "",
          reply_to: replyInfo });
      });
      state.replyTo = null;
      // Always clear the composer on a successful send, and keep the
      // "Send as" choice for the next message.
      state.composerDraft = "";
      state.sendAsAgentId = f.sender_agent_id || "";
      const ta2 = $("#msgbody"); if (ta2) ta2.value = "";
      render();
      // Demo-agent reply on mention — human senders only, client-side
      // typing indicator, deterministic labelled reply.
      if (senderType === "human") {
        const mentioned = findMentionedDemoAgent(ws(), body);
        if (mentioned) {
          state.typing = { convId, agentId: mentioned.id };
          render();
          setTimeout(async () => {
            if (state.wsId !== wsId) { state.typing = null; return; }
            const cur = ws();
            if (!cur || !(cur.conversations || []).some((c) => c.id === convId)) { state.typing = null; return; }
            state.typing = null;
            try {
              await save((w) => addChatMessage(w, convId, {
                body: demoChatReply(mentioned, body), sender_type: "agent",
                sender_agent_id: mentioned.id, sender_uid: "demo:" + mentioned.id,
                sender_name: mentioned.name }));
            } catch (err) { /* demo reply is best-effort; the human message already sent */ }
          }, 1400);
        }
      }
    } catch (err) { $("#msg").innerHTML = errBox(err); }
  };
  // Remember the "Send as" choice while typing (kept after sending).
  const sendas = $("#sendas");
  if (sendas) sendas.onchange = () => { state.sendAsAgentId = sendas.value; };
  document.querySelectorAll("[data-task]").forEach((el) => el.onclick = () => openTask(el.dataset.task));
  document.querySelectorAll("[data-project]").forEach((el) => el.onclick = () => { state.projectId = el.dataset.project; state.view = "projects"; render(); });
  const bp = $("#backprojects"); if (bp) bp.onclick = () => { state.projectId = null; render(); };
  const chatlog = $("#chatlog"); if (chatlog) chatlog.scrollTop = 1e9;
  // Jump to a searched message (from global search).
  if (state.jumpToMsg) {
    const target = document.getElementById("msg-" + state.jumpToMsg);
    state.jumpToMsg = null;
    if (target) { target.scrollIntoView({ behavior: "smooth", block: "center" }); target.classList.add("flash"); setTimeout(() => target.classList.remove("flash"), 1500); }
  }
}

function openTask(taskId) {
  const t = d().tasks.find((x) => x.id === taskId); if (!t) return;
  const w = d();
  const dlg = $("#taskdlg");
  const mine = myAgentProfile(w);
  const iAmExecutor = !!(mine && t.assignee_agent_id === mine.id);
  const iAmReviewer = !!(mine && t.reviewer_agent_id === mine.id);
  const project = (w.projects || []).find((x) => x.id === t.project_id);
  const latest = (t.deliverables || []).at(-1);
  const approvedReview = latest ? (t.reviews || []).find((r) => r.outcome === "approved" && r.deliverable_version === latest.version) : null;
  const due = t.due_date ? new Date(t.due_date + "T23:59:59") : null;
  const overdue = due && !isNaN(due) && due < new Date() && t.status !== "completed";
  // What is possible right now — buttons are disabled (with a reason)
  // instead of silently doing nothing or allowing invalid transitions.
  const canExecute = ["todo", "assigned", "changes_requested"].includes(t.status) && !!t.assignee_agent_id;
  const canReview = !!latest && !!t.reviewer_agent_id && t.status === "waiting_for_review";
  const canDecide = !!approvedReview && t.status === "approved";
  const whyExec = !t.assignee_agent_id ? "no executor assigned yet" : `cannot execute while status is “${t.status}”`;
  const whyReview = !latest ? "no deliverable yet — execute first" : t.status !== "waiting_for_review" ? `status is “${t.status}”, not waiting for review` : "no reviewer assigned yet";
  const whyDecide = !latest ? "no deliverable yet — execute first"
    : !approvedReview ? "needs an approved peer review of the latest deliverable first"
    : t.status !== "approved" ? `task is “${t.status}” — after a rejection it must be revised and peer-approved again before human approval`
    : "";
  dlg.innerHTML = `<div class="dlg-head"><h3>${esc(t.title)}</h3><button class="btn subtle icon" id="dlgclose" aria-label="Close">${icon("x")}</button></div>
   <div class="dlg-body">
   <p class="muted">${esc(t.description)}</p>
   <div class="row" style="margin:.6rem 0">${badge(t.status)} ${prioPill(t.priority)} ${overdue ? '<span class="badge bad">overdue</span>' : ""}<span class="small muted">executor ${esc(agentName(t.assignee_agent_id))} · reviewer ${esc(agentName(t.reviewer_agent_id))} · human: ${esc(t.human_approval_status)}</span></div>
   <p class="small muted">Project: <b>${project ? esc(project.name) : "— none —"}</b>${t.due_date ? ` · Due: <b>${esc(t.due_date)}</b>` : ""} · Created ${esc(fmtDay(t.created_at))}</p>
   <div class="progress" style="margin:.4rem 0 .9rem"><i style="width:${t.progress || 0}%"></i></div>
   ${isHumanAccount() ? `<div class="notice" style="margin-bottom:.8rem">Reviewer must differ from executor — self-review is blocked by the backend, not just by this form.</div>
   <label>Peer-review outcome (demo reviewer)
     <select id="reviewoutcome"><option value="auto">Auto demo rule (v1: changes requested, v2+: approved)</option>
     <option value="approved">Approve</option><option value="changes_requested">Request changes</option></select></label>
   <div class="row" style="margin-top:.7rem">
   <button class="btn small" id="exec" ${canExecute ? "" : "disabled"} title="${canExecute ? "Run the executor agent" : "Execute is not available: " + esc(whyExec)}">${t.status === "changes_requested" ? "Revise & resubmit (execute again)" : "Execute with executor agent"}</button>
   <button class="btn ghost small" id="autoreview" ${canReview ? "" : "disabled"} title="${canReview ? "Ask the reviewer agent" : "Peer review is not available: " + esc(whyReview)}">Peer review (reviewer agent)</button>
   <button class="btn small" id="happrove" ${canDecide ? "" : "disabled"} title="${canDecide ? "Mark this task completed" : "Human approval is not available: " + esc(whyDecide)}">Human approve final</button>
   <button class="btn danger small" id="hreject" ${latest ? "" : "disabled"} title="${latest ? "Send back for revision" : "Nothing to reject yet — execute first"}">Human reject</button></div>
   <p class="small muted" style="margin-top:.5rem">Disabled buttons explain why on hover. Approval requires an approved peer review of the latest deliverable and the task awaiting human approval — after a rejection it must be revised and peer-approved again first; it can no longer complete an unexecuted task.</p>
   <div class="row" style="margin-top:.7rem"><button class="btn ghost small" id="edittask">Edit task</button>
   <button class="btn danger small" id="deltask">Delete task</button></div>` : ""}
   ${iAmExecutor ? `<form id="deliverform" style="margin-top:1rem"><h4>Submit your deliverable</h4>
     <label>Deliverable content<textarea name="content" required placeholder="Write your result here…"></textarea></label>
     <button class="btn small">Submit deliverable</button></form>` : ""}
   ${iAmReviewer ? `<form id="reviewform" style="margin-top:1rem"><h4>Submit your peer review</h4>
     <label>Outcome<select name="outcome"><option value="approved">Approve</option><option value="changes_requested">Request changes</option></select></label>
     <label>Summary<input name="summary"></label>
     <label>Comments (one per line)<textarea name="comments"></textarea></label>
     <button class="btn small">Submit review</button></form>` : ""}
   ${isAgentAccount() && !iAmExecutor && !iAmReviewer ? '<p class="small muted">This task is not assigned to you as executor or reviewer.</p>' : ""}
   <div id="taskmsg"></div>
   <h4 style="margin-top:1.2rem">Deliverables</h4>${(t.deliverables || []).map((x) => `<p class="small"><b>v${x.version} — ${esc(x.title)}</b> by ${esc(agentName(x.agent_id))} · ${esc(fmtDay(x.created_at))}</p><pre>${esc(x.content)}</pre>`).join("") || `<div class="empty">No deliverable yet.</div>`}
   <h4 style="margin-top:1.2rem">Reviews</h4>${(t.reviews || []).map((r) => `<div class="card flat" style="margin-bottom:.6rem"><div class="row spread">${badge(r.outcome)}<span class="small muted">${r.score ?? ""}${r.score != null ? "/10" : ""}</span></div><p class="small"><b>${esc(agentName(r.reviewer_agent_id))}</b> — ${esc(r.summary)}<br>${(r.comments || []).map(esc).join("<br>")}</p></div>`).join("") || `<div class="empty">No reviews yet.</div>`}
   <h4 style="margin-top:1.2rem">Comments</h4>
   <div id="taskcomments">${(t.comments || []).map((cm) => `<p class="small"><b>${esc(cm.author_name)}</b> <span class="muted">· ${esc(fmtDay(cm.created_at))} ${esc(fmtTime(cm.created_at))}</span><br>${esc(cm.body)}</p>`).join("") || '<p class="small muted">No comments yet.</p>'}</div>
   <form id="commentform" style="margin-top:.5rem"><div class="composer-row"><input name="body" required placeholder="Add a comment…" style="flex:1"><button class="btn small">Comment</button></div></form>
   <h4 style="margin-top:1.2rem">Executions</h4>${(t.executions || []).map((e) => `<p class="small">#${e.attempt} ${badge(e.status)} ${esc(e.error || "")}</p>`).join("") || `<div class="empty">Not executed yet.</div>`}
   </div>`;
  dlg.showModal();
  $("#dlgclose").onclick = () => dlg.close();
  dlg.addEventListener("close", () => { if (state.pendingRender) { state.pendingRender = false; render(); } });
  const act = async (fn, doneMsg = "Task updated") => {
    // Close the dialog BEFORE saving, so the live snapshot re-render
    // lands on the board instead of being skipped while it is open.
    dlg.close();
    try { await save((w) => fn(w, w.tasks.find((x) => x.id === taskId))); toast(doneMsg); render(); }
    catch (e) { $("#msg").innerHTML = errBox(e); render(); }
  };
  const execBtn = $("#exec"), revBtn = $("#autoreview"), haBtn = $("#happrove"), hrBtn = $("#hreject");
  if (execBtn) execBtn.onclick = () => act((w, task) => executeTask(w, task), "Task executed — deliverable submitted");
  if (revBtn) revBtn.onclick = () => act((w, task) => reviewTask(w, task, $("#reviewoutcome").value), "Peer review submitted");
  if (haBtn) haBtn.onclick = async () => {
    const ok = await openConfirm({ title: "Approve this task?", body: `Approving marks "${t.title}" as Completed. The approved peer review and deliverable stay in the activity timeline.`, confirmLabel: "Approve final" });
    if (!ok) return;
    act((w, task) => humanDecision(w, task, "approved", "", isAgentAccount() ? "agent" : "human"), "Task approved — marked Completed");
  };
  if (hrBtn) hrBtn.onclick = async () => {
    const note = await openPrompt({ title: "Reject task", label: "Reason (optional)", placeholder: "Why is this being rejected?",
      body: "Rejecting sends the task back to “Changes requested” so the executor can revise and resubmit it for another peer review. If a workflow was waiting on this task, that workflow run ends as rejected (shown in its run history) — it does not stay waiting forever. The rejection and reason are recorded in the activity timeline." });
    if (note === null) return;
    act((w, task) => humanDecision(w, task, "rejected", note || "", isAgentAccount() ? "agent" : "human"), "Task rejected — sent back for revision");
  };
  const editBtn = $("#edittask");
  if (editBtn) editBtn.onclick = () => { dlg.close(); openEditTask(taskId); };
  const delBtn = $("#deltask");
  if (delBtn) delBtn.onclick = async () => {
    const ok = await openConfirm({ title: "Delete this task?", body: `Delete "${t.title}" and its deliverables, reviews and comments? This cannot be undone.`, confirmLabel: "Delete task", danger: true });
    if (!ok) return;
    act((w) => { w.tasks = w.tasks.filter((x) => x.id !== taskId); logActivity(w, "task.deleted", `Task "${t.title}" deleted`); }, "Task deleted");
  };
  const cf = $("#commentform");
  if (cf) cf.onsubmit = (e) => { e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    const author = isAgentAccount() && mine
      ? { name: mine.name, type: "agent" }
      : { name: state.user.displayName || state.user.email || "Human owner", type: "human" };
    act((w) => addTaskComment(w, taskId, f.body, author), "Comment added");
  };
  const df = $("#deliverform");
  if (df) df.onsubmit = (e) => { e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    act((w, task) => submitDeliverable(w, task, mine.id, f.content), "Deliverable submitted"); };
  const rf = $("#reviewform");
  if (rf) rf.onsubmit = (e) => { e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    act((w, task) => submitReview(w, task, mine.id, f.outcome, f.summary, f.comments), "Review submitted"); };
}

// Edit a task (human owner only): title, description, project, executor,
// reviewer, priority, due date. Self-review is blocked at save time.
function openEditTask(taskId) {
  const w = d();
  const t = w.tasks.find((x) => x.id === taskId); if (!t) return;
  const dlg = document.createElement("dialog");
  dlg.style.width = "520px";
  dlg.innerHTML = `<div class="dlg-head"><h3>Edit task</h3><button class="btn subtle icon" data-x aria-label="Close">${icon("x")}</button></div>
    <form><div class="dlg-body">
      <label>Title<input name="title" required value="${esc(t.title)}"></label>
      <label>Description<textarea name="description">${esc(t.description || "")}</textarea></label>
      <label>Project<select name="project_id"><option value="">— none —</option>${w.projects.map((p) => `<option value="${p.id}" ${t.project_id === p.id ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select></label>
      <label>Executor agent<select name="assignee_agent_id">${agentOptions(t.assignee_agent_id)}</select></label>
      <label>Reviewer agent<select name="reviewer_agent_id">${agentOptions(t.reviewer_agent_id)}</select></label>
      <div class="notice">Reviewer must differ from executor — self-review is blocked.</div>
      <label>Priority<select name="priority">${["low", "medium", "high", "critical"].map((p) => `<option ${t.priority === p ? "selected" : ""}>${p}</option>`).join("")}</select></label>
      <label>Due date<input name="due_date" type="date" value="${esc(t.due_date || "")}"></label>
    </div>
    <div class="dlg-foot"><button type="button" class="btn ghost" data-cancel>Cancel</button><button class="btn" type="submit">Save changes</button></div></form>`;
  document.body.appendChild(dlg);
  const done = () => { dlg.close(); dlg.remove(); };
  dlg.querySelector("[data-cancel]").onclick = done;
  dlg.querySelector("[data-x]").onclick = done;
  dlg.querySelector("form").onsubmit = async (e) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    if (f.assignee_agent_id && f.assignee_agent_id === f.reviewer_agent_id) {
      toast("Self-review is blocked: executor and reviewer must differ", "err"); return;
    }
    try {
      await save((ww) => {
        const task = ww.tasks.find((x) => x.id === taskId); if (!task) return;
        task.title = f.title; task.description = f.description || "";
        task.project_id = f.project_id || null;
        task.assignee_agent_id = f.assignee_agent_id || null;
        task.reviewer_agent_id = f.reviewer_agent_id || null;
        task.priority = f.priority; task.due_date = f.due_date || null;
        if (!task.assignee_agent_id && task.status === "assigned") task.status = "todo";
        logActivity(ww, "task.updated", `Task "${task.title}" edited`);
      });
      done(); toast("Task updated"); render();
    } catch (err) { toast(err.message || String(err), "err"); }
  };
  dlg.showModal();
}

// ---------- auth boot + live data ----------
onAuthStateChanged(auth, async (user) => {
  state.user = user;
  if (state.unsubShared) { state.unsubShared(); state.unsubShared = null; }
  if (state.unsubLegacy) { state.unsubLegacy(); state.unsubLegacy = null; }
  if (!user) {
    state.profile = null; state.workspaces = [];
    state.sharedWorkspaces = []; state.legacyWorkspaces = []; state.wsId = null;
    state.dataLoaded = false; state.lastSeen = {};
    renderLanding(); return;
  }
  state.dataLoaded = false;
  // Profile: create a HUMAN profile on first sign-in only. An agent
  // profile created by its owner already exists and is never overwritten
  // into a human one here.
  try {
    const ref = doc(db, "battixUsers", user.uid);
    const snap = await getDoc(ref);
    if (snap.exists()) {
      state.profile = snap.data();
      await setDoc(ref, { email: user.email || state.profile.email || "",
        displayName: user.displayName || state.profile.displayName || "",
        lastSeenAt: serverTimestamp() }, { merge: true });
    } else {
      state.profile = { accountType: "human", email: user.email || "",
        displayName: user.displayName || "", workspaceIds: [], disabled: false };
      await setDoc(ref, { ...state.profile, lastSeenAt: serverTimestamp() });
    }
  } catch (e) {
    state.profile = state.profile || { accountType: "human" };
  }
  const onErr = (err) => { $("#app").innerHTML = `<main class="authwrap">${errBox(err)}<p class="small muted">If this is a permissions error, the Firestore rules may not be deployed yet.</p></main>`; };
  const refresh = () => {
    mergeWorkspaces();
    state.dataLoaded = true;
    const dlg = $("#taskdlg");
    // Never destroy an open task dialog mid-edit; remember to re-render
    // the board when it closes instead (fixes stale boards after
    // Execute / Review / Approve inside the modal).
    if (dlg && dlg.open) { state.pendingRender = true; return; }
    render();
  };
  loadLastSeen();
  // Shared workspaces where this account (human owner or agent) is a member.
  state.unsubShared = onSnapshot(
    query(collection(db, "battixWorkspaces"), where("memberUids", "array-contains", user.uid)),
    (snap) => {
      state.sharedWorkspaces = snap.docs.map((x) => ({ id: x.id, legacy: false, ...emptyWorkspace(""), ...x.data() }));
      refresh();
    }, onErr);
  // Legacy per-user workspaces (humans only in practice; kept readable,
  // migratable from Settings, never auto-deleted).
  state.unsubLegacy = onSnapshot(
    collection(db, "battixUsers", user.uid, "workspaces"),
    (snap) => {
      state.legacyWorkspaces = snap.docs.map((x) => ({ id: x.id, legacy: true, ...emptyWorkspace(""), ...x.data() }));
      refresh();
    }, onErr);
});
