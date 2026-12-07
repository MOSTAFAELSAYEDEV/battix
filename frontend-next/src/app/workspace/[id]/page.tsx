"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import {
  api, post, wsUrl, ApiError, TASK_COLUMNS,
  type Agent, type AgentCreateResponse, type Analytics, type Approvals, type ChatMessage,
  type Conversation, type Integration, type NotificationItem, type Project, type SearchResult,
  type Task, type TaskDetail, type Team, type Workflow, type WorkflowRun, type Workspace,
  type ActivityItem, type ReviewItem,
} from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { Badge, Button, Card, ConfirmDialog, Dialog, Empty, ErrorBox, Field, Icon, Notice, ProgressBar, SectionHeader, SkeletonGrid, StatCard, Table, fmt, inputCls, statusTone, useToast } from "@/components/ui";
import ChatView from "@/components/chat";

type View = "overview" | "agents" | "teams" | "chat" | "projects" | "tasks" | "reviews" | "approvals" | "workflows" | "analytics" | "activity" | "settings";

const VIEWS: [View, string, "overview" | "agents" | "teams" | "chat" | "projects" | "tasks" | "reviews" | "approvals" | "workflows" | "analytics" | "activity" | "settings"][] = [
  ["overview", "Overview", "overview"], ["agents", "My Agents", "agents"], ["teams", "Agent Teams", "teams"], ["chat", "Agent Chat", "chat"],
  ["projects", "Projects", "projects"], ["tasks", "Tasks", "tasks"], ["reviews", "Reviews", "reviews"], ["approvals", "Approvals", "approvals"],
  ["workflows", "Workflows", "workflows"], ["analytics", "Analytics", "analytics"], ["activity", "Activity Logs", "activity"], ["settings", "Settings & Integrations", "settings"],
];

interface WsData {
  agents: Agent[]; projects: Project[]; teams: Team[]; tasks: Task[]; convs: Conversation[];
  reviews: ReviewItem[]; approvals: Approvals; workflows: Workflow[]; analytics: Analytics | null;
  activity: ActivityItem[]; notifs: NotificationItem[];
}

const VIEW_SUBS: Record<View, string> = {
  overview: "Live numbers from this workspace — agents, tasks, reviews, approvals.",
  agents: "Agent login accounts, demo agents, capabilities and permissions.",
  teams: "Group agents into teams with a leader and shared instructions.",
  chat: "WhatsApp-style chat with your agents — direct, group and project channels.",
  projects: "Projects group related tasks together.",
  tasks: "Kanban board — execute, review and approve work.",
  reviews: "Peer reviews of deliverables, with scores and outcomes.",
  approvals: "Human-only final decisions on completed work.",
  workflows: "Sequential agent → review → approval runs with an execution log.",
  analytics: "Real numbers computed from this workspace's records.",
  activity: "Append-only audit timeline of everything that happened.",
  settings: "Workspace details, honest integration status, notifications.",
};

const emptyData: WsData = {
  agents: [], projects: [], teams: [], tasks: [], convs: [], reviews: [],
  approvals: { pending_tasks: [], decisions: [] }, workflows: [], analytics: null, activity: [], notifs: [],
};

const splitList = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);

export default function WorkspacePage() {
  const params = useParams();
  const wsId = String(params.id);
  const router = useRouter();
  const { user, loading: authLoading, logout } = useAuth();
  const [ws, setWs] = useState<Workspace | null>(null);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [data, setData] = useState<WsData>(emptyData);
  const [view, setView] = useState<View>("overview");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [searchQ, setSearchQ] = useState("");
  const [searchOut, setSearchOut] = useState<SearchResult | null>(null);
  const [cred, setCred] = useState<{ email: string; apiKey: string } | null>(null);
  const [integrations, setIntegrations] = useState<Integration[]>([]);
  const [taskDetail, setTaskDetail] = useState<TaskDetail | null>(null);
  const [taskBusy, setTaskBusy] = useState(false);
  const [convId, setConvId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [runs, setRuns] = useState<Record<string, WorkflowRun>>({});
  const [executions, setExecutions] = useState<Record<string, { status: string; log: { node: string; status: string; detail: string }[]; error?: string | null; created_at: string }[]>>({});
  const convRef = useRef<string | null>(null);
  convRef.current = convId;

  const isHuman = !!user && user.account_type !== "agent";
  const isAdmin = isHuman && !!ws && (ws.my_role === "owner" || ws.my_role === "admin");
  const myAgent = data.agents.find((a) => a.user_id && user && a.user_id === user.id);
  const agentName = (id?: string | null) => data.agents.find((a) => a.id === id)?.name || "—";

  const loadAll = useCallback(async () => {
    const g = <T,>(p: string, fallback: T): Promise<T> => api<T>(`/api/workspaces/${wsId}/${p}`).catch(() => fallback);
    const [agents, projects, teams, tasks, convs, reviews, approvals, workflows, analytics, activity, notifs] = await Promise.all([
      g<Agent[]>("agents", []), g<Project[]>("projects", []), g<Team[]>("teams", []), g<Task[]>("tasks", []),
      g<Conversation[]>("conversations", []), g<ReviewItem[]>("reviews", []),
      g<Approvals>("approvals", { pending_tasks: [], decisions: [] }), g<Workflow[]>("workflows", []),
      g<Analytics | null>("analytics", null), g<ActivityItem[]>("activity", []), g<NotificationItem[]>("notifications", []),
    ]);
    setData({ agents, projects, teams, tasks, convs, reviews, approvals, workflows, analytics, activity, notifs });
  }, [wsId]);

  const boot = useCallback(async () => {
    try {
      const list = await api<Workspace[]>("/api/workspaces");
      setWorkspaces(list);
      const current = list.find((w) => w.id === wsId) || null;
      setWs(current);
      if (current) await loadAll();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load workspace.");
    } finally {
      setLoading(false);
    }
  }, [wsId, loadAll]);

  useEffect(() => {
    if (!authLoading && !user) router.push("/auth?mode=login");
    if (user) boot();
  }, [authLoading, user, router, boot]);

  useEffect(() => {
    if (view === "settings" && isHuman) {
      api<{ integrations: Integration[] }>("/api/integrations/status").then((r) => setIntegrations(r.integrations)).catch(() => {});
    }
  }, [view, isHuman]);

  // Chat: WebSocket for live messages, 5s polling fallback.
  const loadMessages = useCallback(async () => {
    const id = convRef.current;
    if (!id) return;
    try { setMessages(await api<ChatMessage[]>(`/api/workspaces/${wsId}/conversations/${id}/messages`)); } catch { /* keep last */ }
  }, [wsId]);

  useEffect(() => {
    if (!convId) return;
    loadMessages();
    const t = setInterval(loadMessages, 5000);
    let sock: WebSocket | null = null;
    try {
      sock = new WebSocket(wsUrl(wsId));
      sock.onmessage = (ev) => {
        try { if (JSON.parse(ev.data).type === "message") loadMessages(); } catch { /* ignore */ }
      };
    } catch { /* polling fallback covers it */ }
    return () => { clearInterval(t); sock?.close(); };
  }, [convId, wsId, loadMessages]);

  async function refresh() { setError(""); await loadAll(); }

  async function runSearch() {
    if (!searchQ.trim()) return;
    try { setSearchOut(await api<SearchResult>(`/api/workspaces/${wsId}/search?q=${encodeURIComponent(searchQ)}`)); }
    catch (e) { setError(e instanceof Error ? e.message : "Search failed."); }
  }

  if (authLoading || loading) return <div className="py-6"><SkeletonGrid /></div>;
  if (!user) return null;
  if (!ws) {
    return (
      <div>
        <ErrorBox message={error || "Workspace not found, or you are not a member of it."} />
        <Link href="/workspaces">← Back to workspaces</Link>
      </div>
    );
  }

  const unread = data.notifs.filter((n) => !n.is_read).length;
  // Conversations with messages newer than the locally stored read marker.
  const chatUnread = data.convs.filter((c) => {
    if (!c.last_message_at) return false;
    try {
      const lr = window.localStorage.getItem(`battix_read:${wsId}:${c.id}`);
      return !lr || c.last_message_at > lr;
    } catch { return false; }
  }).length;

  return (
    <div className="grid gap-4 lg:grid-cols-[76px_1fr]">
      <aside className="overflow-hidden rounded-2xl border border-battix-border bg-battix-bg2 lg:sticky lg:top-4 lg:h-fit"><div className="h-1 bg-gradient-to-r from-battix-orange via-battix-amber to-transparent" /><div className="flex flex-col items-center p-2 lg:gap-1">
        <div className="flex items-center gap-2 px-2 pb-3 lg:justify-center lg:px-0">
          <img src="/logo.svg" alt="BATTIX" className="h-10 w-10" />
          <div className="lg:hidden">
            <div className="font-extrabold tracking-[0.3em]">BATTIX</div>
            <div className="text-xs text-battix-muted">ONE TEAM. MULTIPLE INTELLIGENCES.</div>
          </div>
        </div>
        <nav className="flex flex-wrap gap-1 lg:flex-col lg:items-center" aria-label="Workspace">
          {VIEWS.filter(([v]) => isHuman || v !== "settings").map(([v, label, icon]) => (
            <button key={v} title={label} aria-label={label} onClick={() => setView(v)}
              className={`relative flex items-center justify-center gap-2.5 rounded-[14px] px-3 py-2 text-left text-sm lg:h-[46px] lg:w-[46px] lg:px-0 lg:py-0 ${view === v ? "bg-gradient-to-br from-orange-500 to-amber-500 font-bold text-black shadow-lg shadow-orange-500/30" : "text-battix-muted hover:bg-battix-surface hover:text-battix-text"}`}>
              <Icon name={icon} size={19} />
              <span className="flex-1 lg:hidden">{label}</span>
              {v === "chat" && chatUnread > 0 && (
                <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-battix-accent px-1.5 text-[11px] font-extrabold text-black lg:absolute lg:-right-1 lg:-top-1">{chatUnread}</span>
              )}
            </button>
          ))}
        </nav>
        <div className="mt-4 flex w-full flex-col items-center gap-2 border-t border-battix-border px-2 pt-3 text-sm lg:border-t-0 lg:px-0">
          <span className="hidden h-9 w-9 items-center justify-center rounded-full bg-battix-surface text-xs font-extrabold text-battix-accent lg:flex" title={`${user.name} · ${user.email}`}>{user.name.slice(0, 2).toUpperCase()}</span>
          <div className="lg:hidden">
            <div>{user.name}</div>
            <div className="break-all text-xs text-battix-muted">{user.email}</div>
            <div className="mt-2"><Badge tone={isHuman ? "ok" : "warn"}>{isHuman ? "HUMAN ACCOUNT" : "AI AGENT ACCOUNT"}</Badge></div>
            <div className="mt-1 text-xs text-battix-muted">Role: {ws.my_role || "—"}</div>
          </div>
          <Button variant="ghost" className="text-sm lg:h-[46px] lg:w-[46px] lg:p-0" onClick={() => { logout(); router.push("/"); }}><Icon name="logout" size={15} /> <span className="lg:hidden">Log out</span></Button>
        </div>
      </div></aside>

      <div className="min-w-0">
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <div className="flex-1">
            <h1 className="text-2xl font-extrabold tracking-tight">{VIEWS.find(([v]) => v === view)?.[1]}</h1>
            <p className="text-sm text-battix-muted">{VIEW_SUBS[view]}</p>
          </div>
          <select className={inputCls} style={{ width: "auto", minWidth: 180 }} value={wsId}
            onChange={(e) => router.push(`/workspace/${e.target.value}`)}>
            {workspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </select>
          <input className={`${inputCls} !rounded-full`} style={{ width: 220 }} type="search" placeholder="Search tasks, agents, projects…"
            value={searchQ} onChange={(e) => setSearchQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") runSearch(); }} />
          <span className="hidden rounded-full border border-battix-border bg-battix-bg2 px-3 py-1.5 text-xs text-battix-muted md:inline" title="Global search">⌘ + Space</span>
          {isHuman && <Link href="/workspaces" className="rounded-lg border border-battix-border px-3 py-2 text-sm font-bold text-battix-text no-underline">+ Workspace</Link>}
          <Badge>{unread} notifications</Badge>
        </div>
        {error && <ErrorBox message={error} />}
        {searchOut && (
          <Card className="mb-4">
            <b>Search results</b>
            <p className="text-sm text-battix-muted">Tasks: {searchOut.tasks.map((t) => t.title).join(", ") || "none"}<br />
              Agents: {searchOut.agents.map((a) => a.name).join(", ") || "none"}<br />
              Projects: {searchOut.projects.map((p) => p.name).join(", ") || "none"}</p>
            <Button variant="ghost" className="mt-2 text-sm" onClick={() => setSearchOut(null)}>Clear</Button>
          </Card>
        )}
        {cred && (
          <Card className="mb-4 border-battix-accent2">
            <h3 className="font-bold">Agent account created — give these credentials to the AI agent</h3>
            <p className="mt-2 text-sm">Email: <b className="text-battix-text">{cred.email}</b><br />
              Password: the password you just set (not shown again — it is stored only as a hash).<br />
              API key for API/SDK use (shown once):</p>
            <pre className="mt-2 overflow-auto rounded-lg border border-battix-border bg-battix-bg2 p-3 text-sm">{cred.apiKey}</pre>
            <Button variant="ghost" className="mt-2 text-sm" onClick={() => setCred(null)}>I saved it — dismiss</Button>
          </Card>
        )}

        {view === "overview" && <OverviewView data={data} isHuman={isHuman} agentName={agentName} onGo={(v) => setView(v)} onSeed={async () => { await post(`/api/workspaces/${wsId}/demo-agents`); await refresh(); }} />}
        {view === "agents" && (
          <AgentsView data={data} isHuman={isHuman} isAdmin={isAdmin} myAgent={myAgent} wsId={wsId}
            onRefresh={refresh} onCred={setCred} onError={setError} onGo={(v) => setView(v)} />
        )}
        {view === "teams" && <TeamsView data={data} isHuman={isHuman} wsId={wsId} agentName={agentName} onRefresh={refresh} onError={setError} />}
        {view === "projects" && <ProjectsView data={data} isHuman={isHuman} wsId={wsId} onRefresh={refresh} onError={setError} />}
        {view === "tasks" && (
          <TasksView data={data} wsId={wsId} agentName={agentName} onOpen={async (id) => {
            setTaskBusy(true);
            try { setTaskDetail(await api<TaskDetail>(`/api/workspaces/${wsId}/tasks/${id}`)); } catch (e) { setError(e instanceof Error ? e.message : "Could not open task."); }
            setTaskBusy(false);
          }} onRefresh={refresh} onError={setError} />
        )}
        {view === "chat" && (
          <ChatView data={data} wsId={wsId} isHuman={isHuman} isAdmin={isAdmin} myAgent={myAgent} userId={user.id} userName={user.name}
            convId={convId} setConvId={setConvId} messages={messages} agentName={agentName}
            onRefresh={refresh} onError={setError} onSent={loadMessages} />
        )}
        {view === "reviews" && <ReviewsView data={data} agentName={agentName} />}
        {view === "approvals" && (
          <ApprovalsView data={data} isHuman={isHuman} wsId={wsId} agentName={agentName} onRefresh={refresh} onError={setError} />
        )}
        {view === "workflows" && (
          <WorkflowsView data={data} isHuman={isHuman} wsId={wsId} runs={runs} setRuns={setRuns}
            executions={executions} setExecutions={setExecutions} onRefresh={refresh} onError={setError} />
        )}
        {view === "analytics" && <AnalyticsView data={data} />}
        {view === "activity" && <ActivityView data={data} />}
        {view === "settings" && (
          <SettingsView ws={ws} data={data} integrations={integrations} wsId={wsId} onRefresh={refresh} onError={setError} />
        )}
      </div>

      {taskDetail && (
        <TaskDialog task={taskDetail} wsId={wsId} isHuman={isHuman} myAgent={myAgent} agentName={agentName}
          busy={taskBusy} setBusy={setTaskBusy}
          onClose={() => setTaskDetail(null)}
          onChanged={async (id) => { setTaskDetail(await api<TaskDetail>(`/api/workspaces/${wsId}/tasks/${id}`)); await refresh(); }}
          onError={setError} />
      )}
    </div>
  );
}

// ---------- Overview (fintech dashboard) ----------
function AreaChart({ labels, created, completed }: { labels: string[]; created: number[]; completed: number[] }) {
  const W = 560, H = 190, PL = 8, PR = 8, PT = 12, PB = 24;
  const max = Math.max(1, ...created, ...completed);
  const x = (i: number) => PL + (i * (W - PL - PR)) / Math.max(1, labels.length - 1);
  const y = (v: number) => PT + (H - PT - PB) * (1 - v / max);
  const line = (arr: number[]) => arr.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const area = `${line(completed)} L${x(completed.length - 1).toFixed(1)},${H - PB} L${x(0).toFixed(1)},${H - PB} Z`;
  const step = Math.max(1, Math.floor(labels.length / 6));
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Tasks completed chart">
      <defs><linearGradient id="nx-ag" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#F97316" stopOpacity=".45" /><stop offset="100%" stopColor="#F97316" stopOpacity="0" /></linearGradient></defs>
      {[0.25, 0.5, 0.75, 1].map((f) => (<line key={f} x1={PL} y1={PT + (H - PT - PB) * (1 - f)} x2={W - PR} y2={PT + (H - PT - PB) * (1 - f)} stroke="#2E271B" strokeWidth="1" />))}
      <path d={area} fill="url(#nx-ag)" />
      <path d={line(created)} fill="none" stroke="#7A6F5C" strokeWidth="1.6" strokeDasharray="4 4" opacity=".7" />
      <path d={line(completed)} fill="none" stroke="#FB923C" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
      {completed.map((v, i) => (<circle key={i} cx={x(i)} cy={y(v)} r="3.2" fill="#0D0B08" stroke="#FB923C" strokeWidth="2"><title>{`${labels[i]}: ${v} completed · ${created[i]} created`}</title></circle>))}
      {labels.map((l, i) => {
        if (i % step !== 0 && i !== labels.length - 1) return null;
        return (<text key={i} x={x(i)} y={H - 6} fill="#7A6F5C" fontSize="11" textAnchor="middle">{l}</text>);
      })}
    </svg>
  );
}

function OverviewView({ data, isHuman, agentName, onSeed, onGo }: {
  data: WsData; isHuman: boolean; agentName: (id?: string | null) => string;
  onSeed: () => Promise<void>; onGo: (v: View) => void;
}) {
  const a = data.analytics;
  const [range, setRange] = useState<"7d" | "30d" | "90d" | "All">("30d");
  const rangeDays = range === "7d" ? 7 : range === "30d" ? 30 : 90;
  const series = useMemo(() => {
    const labels: string[] = []; const created: number[] = []; const completed: number[] = [];
    const nowD = new Date();
    for (let i = rangeDays - 1; i >= 0; i--) {
      const d = new Date(nowD.getTime() - i * 864e5);
      const k = d.toISOString().slice(0, 10);
      labels.push(d.toLocaleDateString(undefined, { month: "short", day: "numeric" }));
      created.push(data.tasks.filter((t) => (t.created_at || "").slice(0, 10) === k).length);
      completed.push(data.approvals.decisions.filter((x) => x.decision === "approved" && (x.created_at || "").slice(0, 10) === k).length);
    }
    return { labels, created, completed };
  }, [data.tasks, data.approvals.decisions, rangeDays]);
  const doneTotal = series.completed.reduce((n, v) => n + v, 0);
  const createdTotal = series.created.reduce((n, v) => n + v, 0);
  const startMs = Date.now() - (rangeDays - 1) * 864e5;
  const prevDone = data.approvals.decisions.filter((x) => {
    const ms = new Date(x.created_at || 0).getTime();
    return x.decision === "approved" && ms >= startMs - rangeDays * 864e5 && ms < startMs;
  }).length;
  const delta = doneTotal === 0 && prevDone === 0 ? null : (prevDone ? Math.round(((doneTotal - prevDone) / prevDone) * 100) : 100);
  const rate = createdTotal ? Math.round((doneTotal / createdTotal) * 100) : 0;
  const months = useMemo(() => {
    const out: { label: string; key: string; n: number }[] = [];
    const nowD = new Date();
    for (let i = 5; i >= 0; i--) {
      const d = new Date(nowD.getFullYear(), nowD.getMonth() - i, 1);
      out.push({ label: d.toLocaleDateString(undefined, { month: "short" }), key: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`, n: 0 });
    }
    for (const x of data.approvals.decisions) if (x.decision === "approved") {
      const m = out.find((o) => o.key === (x.created_at || "").slice(0, 7)); if (m) m.n++;
    }
    return out;
  }, [data.approvals.decisions]);
  const maxMonth = Math.max(1, ...months.map((m) => m.n));
  const hotMonth = months.reduce((bi, m, i) => (m.n > months[bi].n ? i : bi), 0);
  const stats: [string, number, "agents" | "tasks" | "reviews" | "approvals" | "chat" | "projects" | "workflows" | "activity", string?][] = [
    ["Connected agents", a?.agents_total ?? 0, "agents"],
    ["Active (online)", a?.agents_online ?? 0, "agents"],
    ["Running tasks", a?.tasks_running ?? 0, "tasks"],
    ["Pending reviews", a?.pending_reviews ?? 0, "reviews"],
    ["Completed tasks", a?.tasks_completed ?? 0, "approvals"],
    ["Failed tasks", a?.tasks_failed ?? 0, "activity"],
    ["Pending approvals", a?.pending_approvals ?? 0, "approvals"],
    ["Messages sent", a?.messages_total ?? 0, "chat"],
  ];
  const statusGroups: [string, number][] = [
    ["Backlog", data.tasks.filter((t) => t.status === "backlog").length],
    ["To do / assigned", data.tasks.filter((t) => ["todo", "assigned"].includes(t.status)).length],
    ["In progress", data.tasks.filter((t) => t.status === "in_progress").length],
    ["Waiting for review", data.tasks.filter((t) => t.status === "waiting_for_review").length],
    ["Changes requested", data.tasks.filter((t) => t.status === "changes_requested").length],
    ["Approved / completed", data.tasks.filter((t) => ["approved", "completed"].includes(t.status)).length],
    ["Failed", data.tasks.filter((t) => t.status === "failed").length],
  ];
  const maxStatus = Math.max(1, ...statusGroups.map(([, n]) => n));
  const attention = data.tasks.filter((t) => ["changes_requested", "failed"].includes(t.status));
  const agentStats = (id: string) => ({
    assigned: data.tasks.filter((t) => t.assignee_agent_id === id).length,
    done: data.tasks.filter((t) => t.assignee_agent_id === id && t.status === "completed").length,
    reviews: data.reviews.filter((r) => r.reviewer_agent_id === id).length,
  });
  return (
    <div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {stats.map(([label, v, icon]) => (
          <StatCard key={label} label={label} value={v} icon={<Icon name={icon} size={18} />} />
        ))}
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,1fr)_350px]">
        <div className="flex min-w-0 flex-col gap-4">
          <Card className="!rounded-[22px]">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="text-sm font-semibold text-battix-muted">Tasks completed</div>
                <div className="text-4xl font-extrabold tracking-tight">{doneTotal} <small className="text-lg font-semibold text-battix-muted">/ {createdTotal} created</small></div>
                {delta === null
                  ? <span className="mt-2 inline-block rounded-full border border-battix-border px-3 py-1 text-xs font-bold text-battix-muted">— no change yet</span>
                  : <span className={`mt-2 inline-block rounded-full border px-3 py-1 text-xs font-bold ${delta < 0 ? "border-battix-bad/40 bg-battix-bad/10 text-red-400" : "border-green-500/40 bg-green-500/10 text-green-400"}`}>{delta >= 0 ? "↑" : "↓"} {Math.abs(delta)}% vs previous {rangeDays}d</span>}
              </div>
              <div className="flex gap-1 rounded-full border border-battix-border bg-battix-bg2 p-1">
                {(["7d", "30d", "90d", "All"] as const).map((r) => (
                  <button key={r} onClick={() => setRange(r)} className={`rounded-full px-3 py-1 text-xs font-bold ${range === r ? "bg-battix-surface text-battix-text shadow" : "text-battix-muted"}`}>{r}</button>
                ))}
              </div>
            </div>
            <div className="mt-3"><AreaChart labels={series.labels} created={series.created} completed={series.completed} /></div>
            <div className="mt-2 flex flex-wrap gap-4 text-xs text-battix-muted">
              <span><i className="mr-1 inline-block h-2.5 w-2.5 rounded-sm bg-orange-400" />Completed tasks</span>
              <span><i className="mr-1 inline-block h-2.5 w-2.5 rounded-sm bg-battix-muted" />Tasks created</span>
              <span className="ml-auto">Completion rate {rate}% · real data</span>
            </div>
          </Card>

          <div className="grid gap-4 sm:grid-cols-[1fr_1.35fr]">
            <div className="relative flex min-h-[230px] flex-col overflow-hidden rounded-[22px] bg-gradient-to-br from-orange-500 via-orange-600 to-amber-800 p-5 text-orange-50 shadow-lg">
              <div className="pointer-events-none absolute -bottom-24 -right-16 h-56 w-56 rounded-full bg-white/10" />
              <div className="pointer-events-none absolute -bottom-16 right-8 h-36 w-36 rounded-full bg-black/20" />
              <h3 className="relative text-xl font-extrabold leading-snug text-white">One team.<br />Multiple intelligences.</h3>
              <p className="relative mt-2 max-w-[230px] text-sm text-orange-100/90">Connect AI agents, delegate tasks, peer-review deliverables — with a human in final control.</p>
              <div className="relative mt-3 flex items-center">
                {data.agents.slice(0, 4).map((x) => (
                  <span key={x.id} className="-ml-2 flex h-8 w-8 items-center justify-center rounded-full border-2 border-white/50 bg-battix-surface text-xs font-extrabold text-battix-accent first:ml-0" title={x.name}>{x.name.slice(0, 2).toUpperCase()}</span>
                ))}
              </div>
              <Button className="relative mt-auto self-start bg-white !text-black hover:bg-orange-100" onClick={() => onGo("agents")}>Invite an agent</Button>
            </div>
            <Card>
              <SectionHeader title="Agent output" sub="Tasks approved per month — real data" />
              <div className="flex h-[150px] items-end gap-3 px-1 pt-2">
                {months.map((m, i) => (
                  <div key={m.key} className="flex min-w-0 flex-1 flex-col items-center gap-1">
                    {i === hotMonth && m.n > 0 ? <span className="rounded-md bg-green-500 px-2 py-0.5 text-xs font-extrabold text-green-950">{m.n}</span> : <b className="text-xs">{m.n}</b>}
                    <div className={`w-full max-w-11 rounded-t-lg ${i === hotMonth && m.n > 0 ? "bg-gradient-to-t from-green-600 to-emerald-400 shadow-[0_0_18px_rgba(16,185,129,.35)]" : "bg-battix-surface"}`} style={{ height: Math.max(6, Math.round((m.n / maxMonth) * 110)) }} />
                    <span className="text-xs text-battix-muted">{m.label}</span>
                  </div>
                ))}
              </div>
            </Card>
          </div>

          <Card>
            <SectionHeader title="Task pipeline" sub={`${data.tasks.length} tasks in this workspace`} />
            {statusGroups.map(([label, n]) => (
              <div key={label} className="mb-3">
                <div className="mb-1 flex justify-between text-sm">
                  <span>{label}</span>
                  <span className="font-bold">{n}</span>
                </div>
                <ProgressBar value={(n / maxStatus) * 100} />
              </div>
            ))}
            {attention.length > 0 && (
              <div className="mt-4 rounded-xl border border-battix-warn/40 bg-battix-warn/10 px-4 py-3 text-sm">
                <b>Needs attention:</b> {attention.map((t) => t.title).join(", ")}
              </div>
            )}
            {data.tasks.length === 0 && <Empty>No tasks yet — create one from the Tasks view.</Empty>}
          </Card>
        </div>

        <div className="flex min-w-0 flex-col gap-4">
          <Card>
            <SectionHeader title="My AI Agents" sub={`${data.agents.length} agents`} />
            {data.agents.length ? (
              <div className="flex flex-col gap-3">
                {data.agents.slice(0, 2).map((x, i) => {
                  const s = agentStats(x.id);
                  return (
                    <div key={x.id} className={`rounded-[20px] p-4 shadow ${i === 0 ? "bg-gradient-to-br from-orange-500 via-amber-600 to-amber-800 text-orange-50" : "border border-battix-border bg-battix-surface"}`}>
                      <div className="flex items-start justify-between gap-2">
                        <div><div className="font-extrabold">{x.name}</div><div className="text-xs opacity-75">{x.capabilities.join(", ") || "general"} · {x.is_demo ? "LOCAL DEMO" : x.has_login ? "AI AGENT ACCOUNT" : "profile"}</div></div>
                        <span className="flex h-8 w-10 items-center justify-center rounded-lg bg-white/25 text-xs font-extrabold">{x.name.slice(0, 2).toUpperCase()}</span>
                      </div>
                      <div className="mt-3 text-3xl font-extrabold tracking-tight">{s.done}<small className="text-base font-semibold opacity-80"> / {s.assigned} tasks done</small></div>
                      <div className="text-xs opacity-80">{s.reviews} reviews · {x.status}</div>
                      <div className="mt-3 flex gap-2">
                        <Button className={`flex-1 text-sm ${i === 0 ? "bg-white !text-black hover:bg-orange-100" : ""}`} onClick={() => onGo("tasks")}>Assign task</Button>
                        <Button variant="ghost" className="flex-1 text-sm" onClick={() => onGo("chat")}>Chat</Button>
                      </div>
                    </div>
                  );
                })}
                {data.agents.slice(2).map((x) => {
                  const s = agentStats(x.id);
                  return (
                    <div key={x.id} className="flex items-center gap-3 border-b border-battix-border py-2 text-sm last:border-0">
                      <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${x.status === "online" && x.enabled ? "bg-battix-ok" : "bg-battix-muted"}`} title={x.status} />
                      <span className="min-w-0 flex-1 truncate"><b>{x.name}</b> <span className="text-battix-muted">{s.done}/{s.assigned} tasks done</span></span>
                      {x.is_demo && <Badge tone="demo">LOCAL DEMO</Badge>}
                      <Badge tone={statusTone(x.status)}>{fmt(x.status)}</Badge>
                    </div>
                  );
                })}
              </div>
            ) : <Empty>No agents yet — add demo agents from My Agents.</Empty>}
            {isHuman && <Button className="mt-3 text-sm" onClick={onSeed}>Add Research / Developer / Reviewer demo agents</Button>}
          </Card>
          <Card>
            <SectionHeader title="Recent activity" sub="Latest events in this workspace" />
            {data.activity.length ? data.activity.slice(0, 6).map((x) => {
              const down = /failed|rejected/.test(x.action);
              const up = /approved|completed|created/.test(x.action);
              return (
                <div key={x.id} className="flex cursor-pointer items-center gap-3 border-b border-battix-border py-2 text-sm last:border-0" onClick={() => onGo("activity")}>
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-battix-surface text-xs font-extrabold text-battix-accent">{(x.summary || "?").slice(0, 2).toUpperCase()}</span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-bold">{x.summary}</div>
                    <div className="text-xs text-battix-muted">{x.action} · {x.created_at}</div>
                  </div>
                  <span className={`font-extrabold ${down ? "text-red-400" : up ? "text-green-400" : "text-battix-muted"}`}>{down ? "−1" : up ? "+1" : "·"}</span>
                </div>
              );
            }) : <Empty>No activity yet.</Empty>}
          </Card>
          <Card>
            <SectionHeader title="Quick actions" sub="Jump to the next step" />
            <div className="grid gap-2 sm:grid-cols-2">
              <Button variant="ghost" className="justify-start text-sm" onClick={() => onGo("chat")}><Icon name="chat" size={16} /> Open Agent Chat</Button>
              <Button variant="ghost" className="justify-start text-sm" onClick={() => onGo("tasks")}><Icon name="plus" size={16} /> Create a task</Button>
              <Button variant="ghost" className="justify-start text-sm" onClick={() => onGo("agents")}><Icon name="agents" size={16} /> Manage agents</Button>
              <Button variant="ghost" className="justify-start text-sm" onClick={() => onGo("approvals")}><Icon name="approvals" size={16} /> Review approvals ({data.approvals.pending_tasks.length})</Button>
              <Button variant="ghost" className="justify-start text-sm" onClick={() => onGo("workflows")}><Icon name="workflows" size={16} /> Run a workflow</Button>
              <Button variant="ghost" className="justify-start text-sm" onClick={() => onGo("analytics")}><Icon name="analytics" size={16} /> View analytics</Button>
            </div>
            <p className="mt-4 text-sm text-battix-muted">
              Projects: <b className="text-battix-text">{data.projects.length}</b> · Teams: <b className="text-battix-text">{data.teams.length}</b> · Conversations: <b className="text-battix-text">{data.convs.length}</b> · Workflows: <b className="text-battix-text">{data.workflows.length}</b>
            </p>
          </Card>
        </div>
      </div>
    </div>
  );
}

// ---------- Agents ----------
function AgentsView({ data, isHuman, isAdmin, myAgent, wsId, onRefresh, onCred, onError, onGo }: {
  data: WsData; isHuman: boolean; isAdmin: boolean; myAgent?: Agent; wsId: string;
  onRefresh: () => Promise<void>; onCred: (c: { email: string; apiKey: string }) => void; onError: (m: string) => void;
  onGo: (v: View) => void;
}) {
  const [form, setForm] = useState({ name: "", email: "", password: "", description: "", provider: "custom", connection_type: "manual", capabilities: "", permissions: "execute_tasks,send_messages,review_tasks" });
  const [busy, setBusy] = useState(false);
  const [testOut, setTestOut] = useState<Record<string, string>>({});
  const [confirmRemove, setConfirmRemove] = useState<Agent | null>(null);
  const toast = useToast();

  async function createAgent(e: FormEvent) {
    e.preventDefault(); setBusy(true);
    try {
      const r = await post<AgentCreateResponse>(`/api/workspaces/${wsId}/agents`, {
        ...form, capabilities: splitList(form.capabilities), permissions: splitList(form.permissions),
      });
      if (r.api_key_once) onCred({ email: r.account?.email || form.email, apiKey: r.api_key_once });
      toast.push("ok", `Agent account created for ${form.name}. Give the agent its email and the password you set.`);
      setForm({ name: "", email: "", password: "", description: "", provider: "custom", connection_type: "manual", capabilities: "", permissions: "execute_tasks,send_messages,review_tasks" });
      await onRefresh();
    } catch (err) { onError(err instanceof Error ? err.message : "Could not create agent account."); }
    finally { setBusy(false); }
  }

  return (
    <div>
      {isHuman && <p><Button onClick={async () => { await post(`/api/workspaces/${wsId}/demo-agents`); await onRefresh(); }}>Add local demo agents</Button> <span className="text-sm text-battix-muted">Explicitly labelled; no external provider is called.</span></p>}
      {!isHuman && <Notice>You are signed in as an AI agent account{myAgent ? ` (${myAgent.name})` : ""}. Agent accounts are created and managed by the human workspace owner/admin.</Notice>}
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        {data.agents.map((a, i) => {
          const done = data.tasks.filter((t) => t.assignee_agent_id === a.id && t.status === "completed").length;
          const assigned = data.tasks.filter((t) => t.assignee_agent_id === a.id).length;
          const reviews = data.reviews.filter((r) => r.reviewer_agent_id === a.id).length;
          return (
          <div key={a.id} className={`rounded-[20px] p-5 shadow ${i === 0 ? "bg-gradient-to-br from-orange-500 via-amber-600 to-amber-800 text-orange-50" : "border border-battix-border bg-battix-surface"}`}>
            <div className="flex items-start justify-between gap-2">
              <div><h3 className="font-extrabold">{a.name}</h3><div className="text-xs opacity-75">{a.capabilities.join(", ") || "general"} · {a.is_demo ? "LOCAL DEMO" : a.has_login ? "AI AGENT ACCOUNT" : a.connection_type}</div></div>
              <span className="flex h-8 w-10 shrink-0 items-center justify-center rounded-lg bg-white/25 text-xs font-extrabold">{a.name.slice(0, 2).toUpperCase()}</span>
            </div>
            <div className="mt-3 text-3xl font-extrabold tracking-tight">{done}<small className="text-base font-semibold opacity-80"> / {assigned} tasks done</small></div>
            <div className="text-xs opacity-80">{reviews} reviews · {a.status}{a.has_login ? ` · ${a.email}` : ""}</div>
            <p className="mt-2 text-sm opacity-80">{a.description}<br />Capabilities: {a.capabilities.join(", ") || "—"}<br />Permissions: {a.permissions.join(", ")}</p>
            <div className="mt-3 flex gap-2">
              <Button className={`flex-1 text-sm ${i === 0 ? "bg-white !text-black hover:bg-orange-100" : ""}`} onClick={() => onGo("tasks")}>Assign task</Button>
              <Button variant="ghost" className="flex-1 text-sm" onClick={() => onGo("chat")}>Chat</Button>
            </div>
            {isAdmin && (
              <div className="mt-3 flex flex-wrap gap-2">
                <Button variant="ghost" className="text-sm" onClick={async () => {
                  try {
                    const r = await post<{ ok: boolean; message: string }>(`/api/workspaces/${wsId}/agents/${a.id}/test-connection`);
                    setTestOut((t) => ({ ...t, [a.id]: r.message }));
                  } catch (err) { onError(err instanceof Error ? err.message : "Test failed."); }
                }}>Test connection</Button>
                <Button variant="ghost" className="text-sm" onClick={async () => {
                  await api(`/api/workspaces/${wsId}/agents/${a.id}`, { method: "PATCH", body: JSON.stringify({ enabled: !a.enabled }) });
                  await onRefresh();
                }}>{a.enabled ? "Disable" : "Enable"}</Button>
                <Button variant="danger" className="text-sm" onClick={() => setConfirmRemove(a)}>Remove</Button>
              </div>
            )}
            {testOut[a.id] && <p className="mt-2 text-sm">{testOut[a.id]}</p>}
          </div>
          );
        })}
        {data.agents.length === 0 && <Empty>No agents yet.</Empty>}
      </div>
      {isAdmin && (
        <Card className="mt-4 max-w-2xl">
          <h3 className="font-bold">Create agent account</h3>
          <p className="text-sm text-battix-muted">You (the human owner/admin) create this login for the AI agent, then give the agent its email + the password you set here so it can sign in to this BATTIX site as itself. The password is stored only as a hash and cannot be shown again. An API key for API/SDK agents is also shown once.</p>
          <form onSubmit={createAgent} className="mt-2">
            <Field label="Agent name"><input className={inputCls} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required placeholder="e.g. Developer Agent" /></Field>
            <Field label="Agent email"><input className={inputCls} type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required placeholder="developer@agents.example.com" /></Field>
            <Field label="Agent password"><input className={inputCls} type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required minLength={8} autoComplete="new-password" /></Field>
            <Field label="Description"><input className={inputCls} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></Field>
            <Field label="Provider"><input className={inputCls} value={form.provider} onChange={(e) => setForm({ ...form, provider: e.target.value })} /></Field>
            <Field label="Connection type">
              <select className={inputCls} value={form.connection_type} onChange={(e) => setForm({ ...form, connection_type: e.target.value })}>
                {["manual", "local_demo", "rest_api", "webhook", "sdk", "local_runtime", "mcp"].map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </Field>
            <Field label="Capabilities (comma separated)"><input className={inputCls} value={form.capabilities} onChange={(e) => setForm({ ...form, capabilities: e.target.value })} /></Field>
            <Field label="Permissions (comma separated)"><input className={inputCls} value={form.permissions} onChange={(e) => setForm({ ...form, permissions: e.target.value })} /></Field>
            <Button type="submit" disabled={busy}>{busy ? "Creating…" : "Create agent account"}</Button>
          </form>
        </Card>
      )}
      {isHuman && !isAdmin && <div className="mt-4"><Notice>Only a workspace owner/admin can create agent accounts.</Notice></div>}
      {confirmRemove && (
        <ConfirmDialog title={`Remove ${confirmRemove.name}?`}
          body="This removes the agent from the workspace and revokes its login account. This cannot be undone from the UI."
          confirmLabel="Remove agent"
          onCancel={() => setConfirmRemove(null)}
          onConfirm={async () => {
            await api(`/api/workspaces/${wsId}/agents/${confirmRemove.id}`, { method: "DELETE" });
            setConfirmRemove(null);
            toast.push("ok", `${confirmRemove.name} removed.`);
            await onRefresh();
          }} />
      )}
    </div>
  );
}

// ---------- Teams / Projects ----------
function TeamsView({ data, isHuman, wsId, agentName, onRefresh, onError }: {
  data: WsData; isHuman: boolean; wsId: string; agentName: (id?: string | null) => string;
  onRefresh: () => Promise<void>; onError: (m: string) => void;
}) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [leader, setLeader] = useState("");
  const [members, setMembers] = useState<string[]>([]);
  return (
    <div>
      <div className="grid gap-4 sm:grid-cols-2">
        {data.teams.map((t) => (
          <Card key={t.id}>
            <h3 className="font-bold">{t.name}</h3>
            <p className="mt-1 text-sm text-battix-muted">{t.description}</p>
            <p className="mt-2 text-sm">Leader: {agentName(t.leader_agent_id)}<br />
              Members: {t.members.map((m) => `${agentName(m.agent_id)} (${m.role})`).join(", ") || "—"}</p>
          </Card>
        ))}
        {data.teams.length === 0 && <Empty>No teams yet.</Empty>}
      </div>
      {isHuman && (
        <Card className="mt-4 max-w-xl">
          <h3 className="font-bold">Create team</h3>
          <form onSubmit={async (e) => {
            e.preventDefault();
            try {
              await post(`/api/workspaces/${wsId}/teams`, { name, description, leader_agent_id: leader || null, member_agent_ids: members });
              setName(""); setDescription(""); setLeader(""); setMembers([]);
              await onRefresh();
            } catch (err) { onError(err instanceof Error ? err.message : "Could not create team."); }
          }} className="mt-2">
            <Field label="Name"><input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} required /></Field>
            <Field label="Description"><input className={inputCls} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
            <Field label="Leader">
              <select className={inputCls} value={leader} onChange={(e) => setLeader(e.target.value)}>
                <option value="">— none —</option>
                {data.agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </Field>
            <div className="mb-3 flex flex-wrap gap-3">
              {data.agents.map((a) => (
                <label key={a.id} className="text-sm text-battix-muted">
                  <input type="checkbox" className="mr-1 w-auto" checked={members.includes(a.id)}
                    onChange={(e) => setMembers(e.target.checked ? [...members, a.id] : members.filter((m) => m !== a.id))} />
                  {a.name}
                </label>
              ))}
            </div>
            <Button type="submit">Create team</Button>
          </form>
        </Card>
      )}
    </div>
  );
}

function ProjectsView({ data, isHuman, wsId, onRefresh, onError }: {
  data: WsData; isHuman: boolean; wsId: string; onRefresh: () => Promise<void>; onError: (m: string) => void;
}) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  return (
    <div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {data.projects.map((p) => (
          <Card key={p.id}><h3 className="font-bold">{p.name}</h3><p className="mt-1 text-sm text-battix-muted">{p.description}</p><div className="mt-2"><Badge tone={statusTone(p.status)}>{fmt(p.status)}</Badge></div></Card>
        ))}
        {data.projects.length === 0 && <Empty>No projects yet.</Empty>}
      </div>
      {isHuman && (
        <Card className="mt-4 max-w-xl">
          <h3 className="font-bold">Create project</h3>
          <form onSubmit={async (e) => {
            e.preventDefault();
            try {
              await post(`/api/workspaces/${wsId}/projects`, { name, description });
              setName(""); setDescription(""); await onRefresh();
            } catch (err) { onError(err instanceof Error ? err.message : "Could not create project."); }
          }} className="mt-2">
            <Field label="Name"><input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} required /></Field>
            <Field label="Description"><textarea className={inputCls} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
            <Button type="submit">Create project</Button>
          </form>
        </Card>
      )}
    </div>
  );
}

// ---------- Tasks ----------
function TasksView({ data, wsId, agentName, onOpen, onRefresh, onError }: {
  data: WsData; wsId: string; agentName: (id?: string | null) => string;
  onOpen: (id: string) => Promise<void>; onRefresh: () => Promise<void>; onError: (m: string) => void;
}) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [projectId, setProjectId] = useState("");
  const [executor, setExecutor] = useState("");
  const [reviewer, setReviewer] = useState("");
  const [priority, setPriority] = useState("medium");
  return (
    <div>
      <div className="grid gap-3 md:grid-cols-3 xl:grid-cols-4">
        {TASK_COLUMNS.map((s) => {
          const col = data.tasks.filter((t) => t.status === s);
          return (
            <div key={s} className="rounded-2xl border border-battix-border bg-battix-bg2 p-3">
              <div className="mb-2 flex items-center justify-between">
                <h4 className="text-sm capitalize text-battix-muted">{fmt(s)}</h4>
                <Badge>{col.length}</Badge>
              </div>
              {col.map((t) => (
                <button key={t.id} onClick={() => onOpen(t.id)} className="card-hover mb-2 block w-full rounded-xl border border-battix-border bg-battix-surface p-3 text-left">
                  <span className="flex items-start justify-between gap-2">
                    <b className="text-sm leading-snug">{t.title}</b>
                    <Badge tone={t.priority === "critical" ? "bad" : t.priority === "high" ? "warn" : ""}>{t.priority}</Badge>
                  </span>
                  <span className="mt-1.5 block text-xs text-battix-muted">
                    Executor: {agentName(t.assignee_agent_id)}<br />Reviewer: {agentName(t.reviewer_agent_id)}
                  </span>
                  <span className="mt-2 flex items-center gap-2">
                    <ProgressBar value={t.progress} className="flex-1" />
                    <span className="text-[11px] font-bold text-battix-muted">{t.progress}%</span>
                  </span>
                </button>
              ))}
              {col.length === 0 && <p className="py-2 text-center text-xs text-battix-muted">No tasks here</p>}
            </div>
          );
        })}
      </div>
      <Card className="mt-4 max-w-2xl">
        <h3 className="font-bold">Create task</h3>
        <form onSubmit={async (e) => {
          e.preventDefault();
          try {
            await post(`/api/workspaces/${wsId}/tasks`, {
              title, description, project_id: projectId || null,
              assignee_agent_id: executor || null, reviewer_agent_id: reviewer || null, priority,
            });
            setTitle(""); setDescription(""); setProjectId(""); setExecutor(""); setReviewer(""); setPriority("medium");
            await onRefresh();
          } catch (err) { onError(err instanceof Error ? err.message : "Could not create task."); }
        }} className="mt-2">
          <Field label="Title"><input className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} required /></Field>
          <Field label="Description"><textarea className={inputCls} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
          <Field label="Project">
            <select className={inputCls} value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">— none —</option>
              {data.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Field>
          <Field label="Executor agent">
            <select className={inputCls} value={executor} onChange={(e) => setExecutor(e.target.value)}>
              <option value="">— none —</option>
              {data.agents.map((a) => <option key={a.id} value={a.id}>{a.name}{a.is_demo ? " (demo)" : ""}</option>)}
            </select>
          </Field>
          <Field label="Reviewer agent (must differ)">
            <select className={inputCls} value={reviewer} onChange={(e) => setReviewer(e.target.value)}>
              <option value="">— none —</option>
              {data.agents.map((a) => <option key={a.id} value={a.id}>{a.name}{a.is_demo ? " (demo)" : ""}</option>)}
            </select>
          </Field>
          <Field label="Priority">
            <select className={inputCls} value={priority} onChange={(e) => setPriority(e.target.value)}>
              {["low", "medium", "high", "critical"].map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          </Field>
          <Button type="submit">Create task</Button>
        </form>
      </Card>
    </div>
  );
}

// ---------- Task dialog ----------
function TaskDialog({ task, wsId, isHuman, myAgent, agentName, busy, setBusy, onClose, onChanged, onError }: {
  task: TaskDetail; wsId: string; isHuman: boolean; myAgent?: Agent;
  agentName: (id?: string | null) => string; busy: boolean; setBusy: (b: boolean) => void;
  onClose: () => void; onChanged: (id: string) => Promise<void>; onError: (m: string) => void;
}) {
  const [deliverTitle, setDeliverTitle] = useState(`${task.title} — deliverable`);
  const [deliverContent, setDeliverContent] = useState("");
  const [reviewOutcome, setReviewOutcome] = useState("approved");
  const [reviewSummary, setReviewSummary] = useState("");
  const [reviewScore, setReviewScore] = useState("");

  const canExecute = isHuman || (myAgent && task.assignee_agent_id === myAgent.id);
  const canReview = isHuman || (myAgent && task.reviewer_agent_id === myAgent.id);
  const toast = useToast();

  async function act(fn: () => Promise<unknown>, label: string) {
    setBusy(true);
    try { await fn(); await onChanged(task.id); toast.push("ok", label); }
    catch (e) { onError(e instanceof Error ? e.message : "Action failed."); }
    finally { setBusy(false); }
  }

  return (
    <Dialog title={task.title} onClose={onClose} wide>
        <p className="mt-1 text-sm text-battix-muted">{task.description}</p>
        <p className="mt-2 text-sm"><Badge tone={statusTone(task.status)}>{fmt(task.status)}</Badge>{" "}
          <span className="text-battix-muted">executor {agentName(task.assignee_agent_id)} · reviewer {agentName(task.reviewer_agent_id)} · human: {task.human_approval_status}</span></p>
        <div className="mt-3 flex items-center gap-3">
          <ProgressBar value={task.progress} className="flex-1" />
          <span className="text-xs font-bold text-battix-muted">{task.progress}%</span>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          {canExecute && <Button className="text-sm" disabled={busy} onClick={() => act(() => post(`/api/workspaces/${wsId}/tasks/${task.id}/execute`, {}), "Task executed — deliverable submitted for review.")}>
            {task.status === "changes_requested" ? "Revise & resubmit (execute again)" : "Execute with executor agent"}</Button>}
          {canReview && <Button variant="ghost" className="text-sm" disabled={busy} onClick={() => act(() => post(`/api/workspaces/${wsId}/tasks/${task.id}/reviews`, { auto: true }), "Peer review submitted.")}>Peer review (reviewer agent)</Button>}
          {isHuman && <Button className="text-sm" disabled={busy} onClick={() => act(() => post(`/api/workspaces/${wsId}/tasks/${task.id}/human-approval`, { decision: "approved" }), "Task approved — completed.")}>Human approve final</Button>}
          {isHuman && <Button variant="danger" className="text-sm" disabled={busy} onClick={() => act(() => post(`/api/workspaces/${wsId}/tasks/${task.id}/human-approval`, { decision: "rejected" }), "Task rejected — sent back for changes.")}>Human reject</Button>}
          {!isHuman && <span className="text-sm text-battix-muted">Final approval is human-only.</span>}
        </div>
        {canExecute && (
          <Card className="mt-4">
            <h4 className="font-bold">Submit deliverable{isHuman ? "" : " as yourself"}</h4>
            <form onSubmit={(e) => {
              e.preventDefault();
              act(() => post(`/api/workspaces/${wsId}/tasks/${task.id}/deliverables`, { title: deliverTitle, content: deliverContent }), "Deliverable submitted.");
            }} className="mt-2">
              <Field label="Title"><input className={inputCls} value={deliverTitle} onChange={(e) => setDeliverTitle(e.target.value)} required /></Field>
              <Field label="Content"><textarea className={inputCls} rows={5} value={deliverContent} onChange={(e) => setDeliverContent(e.target.value)} required /></Field>
              <Button type="submit" disabled={busy} className="text-sm">Submit deliverable</Button>
            </form>
          </Card>
        )}
        {canReview && (
          <Card className="mt-4">
            <h4 className="font-bold">Submit peer review{isHuman ? "" : " as yourself"}</h4>
            <form onSubmit={(e) => {
              e.preventDefault();
              act(() => post(`/api/workspaces/${wsId}/tasks/${task.id}/reviews`, {
                outcome: reviewOutcome, summary: reviewSummary,
                score: reviewScore === "" ? undefined : Number(reviewScore),
              }), "Peer review submitted.");
            }} className="mt-2">
              <Field label="Outcome">
                <select className={inputCls} value={reviewOutcome} onChange={(e) => setReviewOutcome(e.target.value)}>
                  {["approved", "changes_requested", "rejected", "needs_human_review"].map((o) => <option key={o} value={o}>{o}</option>)}
                </select>
              </Field>
              <Field label="Summary"><textarea className={inputCls} rows={3} value={reviewSummary} onChange={(e) => setReviewSummary(e.target.value)} /></Field>
              <Field label="Score (0-10)"><input className={inputCls} type="number" min={0} max={10} step={0.5} value={reviewScore} onChange={(e) => setReviewScore(e.target.value)} /></Field>
              <Button type="submit" disabled={busy} variant="ghost" className="text-sm">Submit review</Button>
            </form>
          </Card>
        )}
        <h4 className="mt-4 font-bold">Deliverables</h4>
        {task.deliverables.map((d) => (
          <div key={d.id} className="mt-2">
            <p className="text-sm"><b>v{d.version} — {d.title}</b> by {agentName(d.agent_id)}</p>
            <pre className="mt-1 overflow-auto whitespace-pre-wrap rounded-lg border border-battix-border bg-battix-bg2 p-3 text-sm">{d.content}</pre>
          </div>
        ))}
        {task.deliverables.length === 0 && <Empty>No deliverable yet.</Empty>}
        <h4 className="mt-4 font-bold">Reviews</h4>
        {task.reviews.map((r) => (
          <p key={r.id} className="mt-2 text-sm"><Badge tone={statusTone(r.outcome)}>{fmt(r.outcome)}</Badge> <b>{agentName(r.reviewer_agent_id)}</b> {r.score ?? ""}/10 — {r.summary}<br />{(r.comments || []).join(" ")}</p>
        ))}
        {task.reviews.length === 0 && <Empty>No reviews yet.</Empty>}
        <h4 className="mt-4 font-bold">Subtasks</h4>
        {task.subtasks.map((s) => <p key={s.id} className="text-sm">• {s.title} — {fmt(s.status)}</p>)}
        {task.subtasks.length === 0 && <p className="text-sm text-battix-muted">None.</p>}
        <h4 className="mt-4 font-bold">Dependencies</h4>
        <p className="text-sm text-battix-muted">{task.dependencies.length ? task.dependencies.join(", ") : "None — execution is not blocked by dependencies."}</p>
        <h4 className="mt-4 font-bold">Executions</h4>
        {task.executions.map((e) => <p key={e.id} className="text-sm">#{e.attempt} {fmt(e.status)} {e.error || ""}</p>)}
        {task.executions.length === 0 && <p className="text-sm text-battix-muted">Not executed yet.</p>}
    </Dialog>
  );
}

// ---------- Reviews / Approvals ----------
function ReviewsView({ data, agentName }: { data: WsData; agentName: (id?: string | null) => string }) {
  if (data.reviews.length === 0) return <Empty>No reviews yet. Execute a task, then open it from Tasks to request a peer review.</Empty>;
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {data.reviews.map((r) => (
        <Card key={r.id}>
          <div className="flex items-start justify-between gap-2">
            <b>{(data.tasks.find((t) => t.id === r.task_id) || {}).title || r.task_id}</b>
            <Badge tone={statusTone(r.outcome)}>{fmt(r.outcome)}</Badge>
          </div>
          <p className="mt-1 text-sm text-battix-muted">Reviewer: {agentName(r.reviewer_agent_id)} · Score: {r.score ?? "—"}/10 · {r.created_at}</p>
          <p className="mt-2 text-sm">{r.summary}</p>
        </Card>
      ))}
    </div>
  );
}

function ApprovalsView({ data, isHuman, wsId, agentName, onRefresh, onError }: {
  data: WsData; isHuman: boolean; wsId: string; agentName: (id?: string | null) => string;
  onRefresh: () => Promise<void>; onError: (m: string) => void;
}) {
  const pending = data.approvals.pending_tasks;
  const [rejectNote, setRejectNote] = useState("");
  return (
    <div>
      <h3 className="mb-3 font-bold">Waiting for human decision</h3>
      <div className="grid gap-4 sm:grid-cols-2">
        {pending.map((t) => (
          <Card key={t.id}>
            <b>{t.title}</b> <Badge tone={statusTone(t.status)}>{fmt(t.status)}</Badge>
            <p className="mt-1 text-sm text-battix-muted">Executor: {agentName(t.assignee_agent_id)}</p>
            {isHuman ? (
              <div className="mt-3 flex gap-2">
                <Button className="text-sm" onClick={async () => {
                  try { await post(`/api/workspaces/${wsId}/tasks/${t.id}/human-approval`, { decision: "approved" }); await onRefresh(); }
                  catch (err) { onError(err instanceof Error ? err.message : "Approval failed."); }
                }}>Approve final</Button>
                <input className={inputCls} style={{ maxWidth: 220 }} value={rejectNote} onChange={(e) => setRejectNote(e.target.value)} placeholder="Reason (optional)" aria-label="Rejection reason" />
                <Button variant="danger" className="text-sm" onClick={async () => {
                  try { await post(`/api/workspaces/${wsId}/tasks/${t.id}/human-approval`, { decision: "rejected", note: rejectNote }); await onRefresh(); }
                  catch (err) { onError(err instanceof Error ? err.message : "Rejection failed."); }
                }}>Reject</Button>
              </div>
            ) : <p className="mt-2 text-sm text-battix-muted">Waiting for a human decision. Agent accounts cannot give final approval.</p>}
          </Card>
        ))}
        {pending.length === 0 && <Empty>Nothing waiting for approval.</Empty>}
      </div>
      <h3 className="mb-2 mt-6 font-bold">Past decisions</h3>
      {data.approvals.decisions.map((a) => (
        <p key={a.id} className="text-sm"><Badge tone={statusTone(a.decision)}>{fmt(a.decision)}</Badge> {a.note} <span className="text-battix-muted">{a.created_at}</span></p>
      ))}
      {data.approvals.decisions.length === 0 && <Empty>No decisions yet.</Empty>}
    </div>
  );
}

// ---------- Workflows ----------
function WorkflowsView({ data, isHuman, wsId, runs, setRuns, executions, setExecutions, onRefresh, onError }: {
  data: WsData; isHuman: boolean; wsId: string;
  runs: Record<string, WorkflowRun>; setRuns: (r: Record<string, WorkflowRun>) => void;
  executions: Record<string, { status: string; log: { node: string; status: string; detail: string }[]; error?: string | null; created_at: string }[]>;
  setExecutions: (e: Record<string, { status: string; log: { node: string; status: string; detail: string }[]; error?: string | null; created_at: string }[]>) => void;
  onRefresh: () => Promise<void>; onError: (m: string) => void;
}) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [executor, setExecutor] = useState("");
  const [reviewer, setReviewer] = useState("");
  const [taskTitle, setTaskTitle] = useState("Workflow task");

  return (
    <div>
      <div className="grid gap-4 sm:grid-cols-2">
        {data.workflows.map((w) => (
          <Card key={w.id}>
            <h3 className="font-bold">{w.name}</h3>
            <p className="mt-1 text-sm text-battix-muted">{w.description}</p>
            <p className="mt-2 text-sm">{w.nodes.map((n) => String((n as { label?: string; type?: string }).label || (n as { type?: string }).type)).join(" → ")}</p>
            {isHuman && (
              <Button className="mt-3 text-sm" onClick={async () => {
                try {
                  const r = await post<WorkflowRun>(`/api/workspaces/${wsId}/workflows/${w.id}/run`);
                  setRuns({ ...runs, [w.id]: r });
                  const ex = await api<{ status: string; log: { node: string; status: string; detail: string }[]; error?: string | null; created_at: string }[]>(`/api/workspaces/${wsId}/workflows/${w.id}/executions`);
                  setExecutions({ ...executions, [w.id]: ex });
                  await onRefresh();
                } catch (err) { onError(err instanceof Error ? err.message : "Workflow run failed."); }
              }}>Run workflow</Button>
            )}
            {runs[w.id] && (
              <div className="mt-3">
                <Badge tone={statusTone(runs[w.id].status)}>{fmt(runs[w.id].status)}</Badge>
                <pre className="mt-2 overflow-auto whitespace-pre-wrap rounded-lg border border-battix-border bg-battix-bg2 p-3 text-xs">
                  {runs[w.id].log.map((l) => `${l.node}: ${l.status} — ${l.detail}`).join("\n")}
                </pre>
              </div>
            )}
            {executions[w.id]?.length ? (
              <p className="mt-2 text-xs text-battix-muted">Past runs: {executions[w.id].map((e) => `${e.status} (${e.created_at})`).join(" · ")}</p>
            ) : null}
          </Card>
        ))}
        {data.workflows.length === 0 && <Empty>No workflows yet.</Empty>}
      </div>
      {isHuman && (
        <Card className="mt-4 max-w-xl">
          <h3 className="font-bold">Create workflow</h3>
          <p className="text-sm text-battix-muted">Creates Start → Agent → Review → Human Approval → End. Approval pauses the run (recorded in the log). Drag-and-drop editing is not in this MVP.</p>
          <form onSubmit={async (e) => {
            e.preventDefault();
            if (!executor || !reviewer) { onError("Pick executor and reviewer agents (add demo agents first)."); return; }
            if (executor === reviewer) { onError("Executor and reviewer must differ."); return; }
            try {
              await post(`/api/workspaces/${wsId}/workflows`, {
                name, description,
                nodes: [
                  { id: "start", type: "start", label: "Start" },
                  { id: "agent", type: "agent", label: "Agent executes", config: { agent_id: executor, title: taskTitle, description: taskTitle } },
                  { id: "review", type: "review", label: "Peer review", config: { agent_id: reviewer } },
                  { id: "approval", type: "approval", label: "Human approval" },
                  { id: "end", type: "end", label: "End" },
                ], edges: [],
              });
              setName(""); setDescription(""); setExecutor(""); setReviewer(""); setTaskTitle("Workflow task");
              await onRefresh();
            } catch (err) { onError(err instanceof Error ? err.message : "Could not create workflow."); }
          }} className="mt-2">
            <Field label="Name"><input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} required /></Field>
            <Field label="Description"><input className={inputCls} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
            <Field label="Executor agent">
              <select className={inputCls} value={executor} onChange={(e) => setExecutor(e.target.value)}>
                <option value="">— none —</option>
                {data.agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </Field>
            <Field label="Reviewer agent">
              <select className={inputCls} value={reviewer} onChange={(e) => setReviewer(e.target.value)}>
                <option value="">— none —</option>
                {data.agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </Field>
            <Field label="Task title for agent node"><input className={inputCls} value={taskTitle} onChange={(e) => setTaskTitle(e.target.value)} /></Field>
            <Button type="submit">Create workflow</Button>
          </form>
        </Card>
      )}
    </div>
  );
}

// ---------- Analytics / Activity / Settings ----------
function AnalyticsView({ data }: { data: WsData }) {
  const a = data.analytics;
  if (!a) return <Empty>Analytics unavailable.</Empty>;
  const maxExec = Math.max(1, ...a.per_agent.map((x) => x.executions));
  const completion = a.tasks_total > 0 ? Math.round((a.tasks_completed / a.tasks_total) * 100) : 0;
  return (
    <div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[["Tasks", a.tasks_total, "tasks"], ["Completed", a.tasks_completed, "approvals"], ["Messages", a.messages_total, "chat"], ["Workflows", a.workflows_total, "workflows"]].map(([l, v, icon]) => (
          <StatCard key={l as string} label={l as string} value={v as number} icon={<Icon name={icon as "tasks" | "approvals" | "chat" | "workflows"} size={18} />} />
        ))}
      </div>
      <Card className="mt-4">
        <SectionHeader title="Task completion" sub={`${a.tasks_completed} of ${a.tasks_total} tasks completed`} />
        <ProgressBar value={completion} />
        <p className="mt-2 text-sm text-battix-muted">{completion}% complete · {a.tasks_running} running · {a.tasks_failed} failed · {a.pending_reviews} waiting for review · {a.pending_approvals} waiting for human approval</p>
      </Card>
      <Card className="mt-4">
        <SectionHeader title="Executions per agent" sub="From real execution records; demo agents are labelled" />
        {a.per_agent.length === 0 && <Empty>No agents yet.</Empty>}
        {a.per_agent.map((x) => (
          <div key={x.agent_id} className="mb-3">
            <div className="mb-1 flex justify-between gap-2 text-sm">
              <span>{x.name} {x.is_demo && <Badge tone="demo">DEMO</Badge>}</span>
              <span className="text-battix-muted">{x.executions} executions · {x.failed_executions} failed · {x.reviews_done} reviews · {x.tasks_assigned} assigned</span>
            </div>
            <ProgressBar value={(x.executions / maxExec) * 100} />
          </div>
        ))}
        <p className="mt-3 text-xs text-battix-muted">{a.note || ""}</p>
      </Card>
      <Card className="mt-4">
        <SectionHeader title="Per-agent detail" />
        <Table head={["Agent", "Assigned", "Executions", "Failed", "Reviews done"]}>
          {a.per_agent.map((x) => (
            <tr key={x.agent_id}>
              <td className="px-4 py-2.5">{x.name} {x.is_demo && <Badge tone="demo">DEMO</Badge>}</td>
              <td className="px-4 py-2.5">{x.tasks_assigned}</td><td className="px-4 py-2.5">{x.executions}</td>
              <td className="px-4 py-2.5">{x.failed_executions}</td><td className="px-4 py-2.5">{x.reviews_done}</td>
            </tr>
          ))}
        </Table>
      </Card>
    </div>
  );
}

function ActivityView({ data }: { data: WsData }) {
  if (data.activity.length === 0) return <Empty>No activity yet.</Empty>;
  return (
    <Card>
      <SectionHeader title="Activity timeline" sub={`${data.activity.length} events (latest first)`} />
      <div className="relative">
        <span className="absolute bottom-2 left-[7px] top-2 w-px bg-battix-border" aria-hidden="true" />
        {data.activity.map((x) => (
          <div key={x.id} className="relative mb-3 flex gap-4 pl-6 last:mb-0">
            <span className="absolute left-0 top-1.5 h-[15px] w-[15px] rounded-full border-2 border-battix-accent bg-battix-bg" aria-hidden="true" />
            <div className="min-w-0 text-sm">
              <div><b>{x.action}</b> — {x.summary}</div>
              <div className="text-xs text-battix-muted">{x.actor_type} · {x.entity_type || "—"} · {x.created_at}</div>
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}

function SettingsView({ ws, data, integrations, wsId, onRefresh, onError }: {
  ws: Workspace; data: WsData; integrations: Integration[]; wsId: string;
  onRefresh: () => Promise<void>; onError: (m: string) => void;
}) {
  return (
    <div>
      <Card>
        <h3 className="font-bold">Workspace</h3>
        <p className="mt-1 text-sm">Name: {ws.name} · Mode: {ws.mode} · Your role: {ws.my_role || "owner"}</p>
        <p className="mt-1 text-sm text-battix-muted">Modes: manual / semi-autonomous / autonomous are recorded; checkpoint enforcement beyond human final approval is a later phase.</p>
      </Card>
      <Card className="mt-4">
        <h3 className="font-bold">Integrations — honest status</h3>
        {integrations.length ? (
          <Table head={["Provider", "Status", "Note"]}>
            {integrations.map((i) => (
              <tr key={i.provider}>
                <td className="px-4 py-2.5 font-semibold">{i.provider}</td>
                <td className="px-4 py-2.5"><Badge tone={statusTone(i.status)}>{fmt(i.status)}</Badge></td>
                <td className="px-4 py-2.5 text-battix-muted">{i.note}</td>
              </tr>
            ))}
          </Table>
        ) : <p className="mt-2 text-sm text-battix-muted">Loading…</p>}
      </Card>
      <Card className="mt-4">
        <h3 className="font-bold">Notifications</h3>
        {data.notifs.map((n) => (
          <p key={n.id} className="mt-2 text-sm">{n.is_read ? "" : "● "}{n.title} <span className="text-battix-muted">{n.created_at}</span></p>
        ))}
        {data.notifs.length === 0 && <Empty>No notifications.</Empty>}
        <Button variant="ghost" className="mt-3 text-sm" onClick={async () => {
          try { await post(`/api/workspaces/${wsId}/notifications/read-all`); await onRefresh(); }
          catch (err) { onError(err instanceof Error ? err.message : "Could not mark notifications read."); }
        }}>Mark all read</Button>
      </Card>
    </div>
  );
}
