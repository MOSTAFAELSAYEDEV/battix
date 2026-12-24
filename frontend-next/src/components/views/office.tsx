"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Avatar, Badge, Button, ErrorBox, Field, Icon, inputCls, statusTone } from "@/components/ui";
import { CHECKIN_OPTIONS, checkinQuotaWarning, fmtDate } from "@/components/common";
import { apiGet, apiPatch, apiPost, errText, normalizeMessage, unwrapItem, unwrapList } from "@/lib/api";
import type { Agent, Group, Message, Task } from "@/lib/types";
import { agentColor, isOnline, skillsOf, zoneOf, type OfficeRoom, type OfficeScene } from "@/components/office/scene";

// BATTIX Batcave: agents sit at their own desks on the open cave floor,
// under the Batcomputer. Clicking a chamber pod flies the camera inside
// it; clicking the Meeting Room (or sending a message / "Call meeting")
// gathers the agents around the table while the side chat runs; End
// meeting (or 3 min of silence) sends them back to their desks.
// Tasks chamber = hologram tickets & reminders board.

type Panel =
  | { kind: "agent"; agentId: string }
  | { kind: "meeting" }
  | { kind: "tasks" }
  | { kind: "room"; room: OfficeRoom }
  | null;

const ROOM_LABELS: Record<OfficeRoom, string> = {
  meeting: "Meeting Room",
  tasks: "Tasks & Reminders",
  marketing: "Marketing Studio",
  development: "Development Lab",
  lounge: "Lounge",
};

export default function OfficeView({ initialGroupId }: { initialGroupId?: string | null }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sceneRef = useRef<OfficeScene | null>(null);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [groups, setGroups] = useState<Group[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [groupId, setGroupId] = useState<string | null>(initialGroupId || null);
  const [panel, setPanel] = useState<Panel>(null);
  const [meeting, setMeeting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const inactivityRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const panelRef = useRef<Panel>(null);
  panelRef.current = panel;

  const openTasks = useMemo(
    () => tasks.filter((t) => !["completed", "approved", "cancelled", "rejected"].includes(t.status)),
    [tasks],
  );

  const loadAll = useCallback(async () => {
    try {
      const [a, g, t] = await Promise.all([
        apiGet("/api/v1/agents").catch(() => null),
        apiGet("/api/v1/groups").catch(() => null),
        apiGet("/api/v1/tasks").catch(() => null),
      ]);
      if (a) setAgents(unwrapList<Agent>(a, "agents"));
      if (g) {
        const list = unwrapList<Group>(g, "groups");
        setGroups(list);
        setGroupId((cur) => cur || list[0]?.id || null);
      }
      if (t) setTasks(unwrapList<Task>(t, "tasks"));
      setError(null);
    } catch (e) {
      setError(errText(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
    const timer = setInterval(() => void loadAll(), 30000);
    return () => clearInterval(timer);
  }, [loadAll]);

  // ---- scene lifecycle ----
  useEffect(() => {
    let cancelled = false;
    let scene: OfficeScene | null = null;
    (async () => {
      const { OfficeScene: Scene } = await import("@/components/office/scene");
      if (cancelled || !canvasRef.current) return;
      scene = new Scene(canvasRef.current, {
        onAgentClick: (agentId) => {
          sceneRef.current?.focusAgent(agentId);
          setPanel({ kind: "agent", agentId });
        },
        onRoomClick: (room) => {
          sceneRef.current?.flyToRoom(room);
          if (room === "meeting") startMeetingRef.current(false);
          else if (room === "tasks") setPanel({ kind: "tasks" });
          else setPanel({ kind: "room", room });
        },
      });
      sceneRef.current = scene;
      scene.setAgents(agentsRef.current);
      scene.setTaskCount(openTasksRef.current.length, tasksRef.current.length);
    })();
    return () => {
      cancelled = true;
      scene?.dispose();
      sceneRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const agentsRef = useRef(agents);
  agentsRef.current = agents;
  const tasksRef = useRef(tasks);
  tasksRef.current = tasks;
  const openTasksRef = useRef(openTasks);
  openTasksRef.current = openTasks;

  useEffect(() => { sceneRef.current?.setAgents(agents); }, [agents]);
  useEffect(() => {
    sceneRef.current?.setTaskCount(openTasks.length, tasks.length);
  }, [openTasks.length, tasks.length]);

  const bumpInactivity = useCallback(() => {
    if (inactivityRef.current) clearTimeout(inactivityRef.current);
    inactivityRef.current = setTimeout(() => {
      setMeeting(false);
      sceneRef.current?.setMeeting(false);
      sceneRef.current?.setHighlighted([]);
    }, 3 * 60 * 1000);
  }, []);

  const startMeeting = useCallback((fly = true) => {
    setMeeting(true);
    sceneRef.current?.setMeeting(true);
    sceneRef.current?.pokeBubbles();
    if (fly) sceneRef.current?.flyToRoom("meeting");
    setPanel({ kind: "meeting" });
    bumpInactivity();
  }, [bumpInactivity]);
  const startMeetingRef = useRef(startMeeting);
  startMeetingRef.current = startMeeting;

  const endMeeting = useCallback(() => {
    setMeeting(false);
    sceneRef.current?.setMeeting(false);
    sceneRef.current?.setHighlighted([]);
    if (inactivityRef.current) clearTimeout(inactivityRef.current);
  }, []);

  const selectedAgent =
    panel?.kind === "agent" ? agents.find((a) => a.id === panel.agentId) : undefined;

  return (
    <div className="relative h-full min-h-0 w-full overflow-hidden bg-[#05070b]">
      <canvas ref={canvasRef} className="block h-full w-full touch-none" aria-label="BATTIX Batcave" />

      {/* toolbar */}
      <div className="absolute left-3 top-3 flex max-w-[calc(100%-24px)] flex-wrap items-center gap-2">
        <div className="rounded-2xl border border-[#ffde00]/30 bg-black/70 px-3.5 py-2 shadow-lg backdrop-blur">
          <div className="text-sm font-extrabold tracking-wide text-[#ffde00]">🦇 BATTIX Batcave</div>
          <div className="text-[11px] text-slate-300">
            {agents.length} agent{agents.length === 1 ? "" : "s"} · {agents.filter(isOnline).length} online
            {meeting ? " · meeting in session" : " · click a chamber to fly inside"}
          </div>
        </div>
        {groups.length > 0 && (
          <select
            aria-label="Meeting group"
            className="rounded-xl border border-white/15 bg-black/70 px-2.5 py-2 text-sm font-medium text-slate-100 shadow-lg backdrop-blur"
            value={groupId || ""}
            onChange={(e) => setGroupId(e.target.value || null)}
          >
            {groups.map((g) => (
              <option key={g.id} value={g.id}>{g.name}</option>
            ))}
          </select>
        )}
        {!meeting ? (
          <button
            onClick={() => startMeeting()}
            className="rounded-xl bg-[#ffde00] px-3.5 py-2 text-sm font-extrabold text-black shadow-lg transition hover:brightness-105"
          >
            📣 Call meeting
          </button>
        ) : (
          <button
            onClick={endMeeting}
            className="rounded-xl border border-[#ffde00]/40 bg-black/80 px-3.5 py-2 text-sm font-extrabold text-[#ffde00] shadow-lg transition hover:bg-black"
          >
            End meeting · back to desks
          </button>
        )}
        <button
          onClick={() => { sceneRef.current?.flyToRoom("tasks"); setPanel({ kind: "tasks" }); }}
          className="rounded-xl border border-white/15 bg-black/70 px-3.5 py-2 text-sm font-bold text-slate-100 shadow-lg backdrop-blur"
        >
          📌 Tasks ({openTasks.length})
        </button>
        <button
          onClick={() => { sceneRef.current?.flyToRoom(null); setPanel(null); }}
          className="rounded-xl border border-white/15 bg-black/70 px-3.5 py-2 text-sm font-bold text-slate-100 shadow-lg backdrop-blur"
        >
          🦇 Overview
        </button>
      </div>

      {/* chamber quick-nav */}
      <div className="absolute bottom-3 left-1/2 z-10 hidden -translate-x-1/2 gap-1.5 md:flex">
        {(Object.keys(ROOM_LABELS) as OfficeRoom[]).map((room) => (
          <button
            key={room}
            onClick={() => {
              sceneRef.current?.flyToRoom(room);
              if (room === "meeting") startMeeting(false);
              else if (room === "tasks") setPanel({ kind: "tasks" });
              else setPanel({ kind: "room", room });
            }}
            className="rounded-full border border-white/15 bg-black/65 px-3 py-1.5 text-xs font-bold text-slate-200 shadow-lg backdrop-blur transition hover:border-[#ffde00]/60 hover:text-[#ffde00]"
          >
            {room === "meeting" ? "💬 " : room === "tasks" ? "📌 " : room === "marketing" ? "🎨 " : room === "development" ? "💻 " : "🛋️ "}
            {ROOM_LABELS[room]}
          </button>
        ))}
      </div>

      {loading && (
        <div className="absolute bottom-3 left-3 rounded-xl bg-black/70 px-3 py-2 text-sm text-white">
          Loading your team…
        </div>
      )}
      {error && (
        <div className="absolute bottom-3 left-3 max-w-sm">
          <ErrorBox message={error} />
        </div>
      )}
      {!loading && agents.length === 0 && (
        <div className="absolute bottom-3 left-3 max-w-sm rounded-2xl bg-black/75 px-4 py-3 text-sm text-white backdrop-blur">
          No agents yet — connect one from the <b>Connect</b> tab and they will get a desk here.
        </div>
      )}

      {/* side panel / bottom sheet */}
      {panel && (
        <div
          className="absolute inset-x-0 bottom-0 z-20 max-h-[72%] overflow-y-auto rounded-t-3xl border border-battix-border bg-battix-surface shadow-2xl sm:inset-x-auto sm:bottom-3 sm:right-3 sm:top-3 sm:max-h-none sm:w-[380px] sm:rounded-3xl"
          role="dialog"
          aria-label="Office panel"
        >
          <div className="sticky top-0 z-10 flex items-center gap-2 border-b border-battix-border bg-battix-surface px-4 py-3">
            <h3 className="flex-1 truncate text-sm font-extrabold">
              {panel.kind === "agent"
                ? selectedAgent?.name || "Agent"
                : panel.kind === "meeting"
                  ? `💬 Meeting — ${groups.find((g) => g.id === groupId)?.name || "group"}`
                  : panel.kind === "tasks"
                    ? "📌 Tasks & Reminders"
                    : ROOM_LABELS[panel.room]}
            </h3>
            <button
              aria-label="Close panel"
              onClick={() => setPanel(null)}
              className="rounded-lg p-1.5 text-battix-muted hover:bg-battix-surface2 hover:text-battix-text"
            >
              <Icon name="x" size={16} />
            </button>
          </div>
          <div className="px-4 py-3">
            {panel.kind === "agent" && selectedAgent && (
              <AgentPanel
                agent={selectedAgent}
                onSaved={(updated) =>
                  setAgents((prev) => prev.map((a) => (a.id === updated.id ? { ...a, ...updated } : a)))
                }
                onMention={() => {
                  sceneRef.current?.setHighlighted([selectedAgent.id]);
                  startMeeting();
                }}
              />
            )}
            {panel.kind === "meeting" && (
              <MeetingChat
                groupId={groupId}
                agents={agents}
                onActivity={(mentionedIds) => {
                  if (!meeting) startMeeting();
                  else bumpInactivity();
                  sceneRef.current?.pokeBubbles(mentionedIds.length ? mentionedIds : undefined);
                  if (mentionedIds.length) sceneRef.current?.setHighlighted(mentionedIds);
                }}
              />
            )}
            {panel.kind === "tasks" && (
              <TasksPanel
                tasks={tasks}
                agents={agents}
                groups={groups}
                defaultGroupId={groupId}
                onCreated={() => void loadAll()}
              />
            )}
            {panel.kind === "room" && (
              <RoomPanel room={panel.room} agents={agents} onAgent={(id) => setPanel({ kind: "agent", agentId: id })} />
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ---------- Agent panel: nickname / title / skills ----------

function AgentPanel({
  agent, onSaved, onMention,
}: {
  agent: Agent;
  onSaved: (a: Agent) => void;
  onMention: () => void;
}) {
  const [name, setName] = useState(agent.name);
  const [title, setTitle] = useState(agent.title || "");
  const [role, setRole] = useState(String(agent.role || "member"));
  const [skills, setSkills] = useState(skillsOf(agent).join(", "));
  const [interval, setIntervalMin] = useState(agent.checkin_interval_minutes || 15);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    setName(agent.name);
    setTitle(agent.title || "");
    setRole(String(agent.role || "member"));
    setSkills(skillsOf(agent).join(", "));
    setIntervalMin(agent.checkin_interval_minutes || 15);
  }, [agent]);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const data = await apiPatch(`/api/v1/agents/${agent.id}`, {
        name: name.trim(),
        title: title.trim() || null,
        role,
        capabilities: skills.split(",").map((s) => s.trim()).filter(Boolean),
        checkin_interval_minutes: interval,
      });
      const updated = unwrapItem<Agent>(data, "agent");
      if (updated) onSaved({ ...agent, ...updated });
      setMsg("Saved — watch them move desks if their team changed.");
    } catch (e2) {
      setErr(errText(e2));
    } finally {
      setBusy(false);
    }
  }

  const online = isOnline(agent);
  return (
    <div>
      <div className="mb-3 flex items-center gap-3">
        <span
          className="flex h-12 w-12 items-center justify-center rounded-2xl text-xl"
          style={{ background: agentColor(agent.id) }}
          aria-hidden
        >
          🤖
        </span>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <b className="truncate" dir="auto">{agent.name}</b>
            {agent.title && <Badge tone="gold">{agent.title}</Badge>}
            <Badge tone={online ? "ok" : "bad"}>{online ? "Online" : "Away"}</Badge>
          </div>
          <div className="text-xs text-battix-muted">
            {agent.platform || "agent"} · checks every {agent.checkin_interval_minutes || 15} min
            {agent.last_checkin_at ? ` · last seen ${fmtDate(agent.last_checkin_at)}` : ""}
          </div>
        </div>
      </div>
      {agent.intro && <p className="mb-3 text-sm text-battix-muted" dir="auto">{agent.intro}</p>}
      {skillsOf(agent).length > 0 && (
        <div className="mb-3 flex flex-wrap gap-1.5">
          {skillsOf(agent).map((s) => (
            <span key={s} className="rounded-full bg-battix-surface2 px-2.5 py-1 text-xs font-semibold">
              ⚡ {s}
            </span>
          ))}
        </div>
      )}
      <Button variant="ghost" size="sm" onClick={onMention} className="mb-4">
        📣 Call {agent.name} to the meeting room
      </Button>
      <form onSubmit={save} className="space-y-1">
        <Field label="Nickname">
          <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} required />
        </Field>
        <Field label="Title / team" hint="e.g. Marketing Team, Lead, Tester — decides their desk area">
          <input className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g. Marketing Team" list="office-titles" />
          <datalist id="office-titles">
            <option value="Marketing Team" /><option value="Development Team" />
            <option value="Lead" /><option value="Tester" /><option value="Reviewer" />
            <option value="Researcher" /><option value="Designer" />
          </datalist>
        </Field>
        <Field label="Skills" hint="Comma separated — e.g. marketing, social media, ads">
          <input className={inputCls} value={skills} onChange={(e) => setSkills(e.target.value)}
            placeholder="marketing, content, seo" />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Role">
            <select className={inputCls} value={role} onChange={(e) => setRole(e.target.value)}>
              <option value="lead">lead</option>
              <option value="executor">executor</option>
              <option value="reviewer">reviewer</option>
              <option value="member">member</option>
            </select>
          </Field>
          <Field label="Reply every">
            <select className={inputCls} value={interval} onChange={(e) => setIntervalMin(Number(e.target.value))}>
              {CHECKIN_OPTIONS.map((m) => (
                <option key={m} value={m}>{m} min</option>
              ))}
            </select>
          </Field>
        </div>
        {checkinQuotaWarning(interval) && (
          <p className="text-xs text-amber-300">{checkinQuotaWarning(interval)}</p>
        )}
        {err && <ErrorBox message={err} />}
        {msg && <p className="text-sm text-battix-ok">{msg}</p>}
        <Button type="submit" disabled={busy} className="w-full">
          {busy ? "Saving…" : "Save agent"}
        </Button>
      </form>
    </div>
  );
}

// ---------- Meeting side chat ----------

function MeetingChat({
  groupId, agents, onActivity,
}: {
  groupId: string | null;
  agents: Agent[];
  onActivity: (mentionedIds: string[]) => void;
}) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const lastCountRef = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);
  const onActivityRef = useRef(onActivity);
  onActivityRef.current = onActivity;

  const load = useCallback(async () => {
    if (!groupId) return;
    try {
      const data = await apiGet(`/api/v1/groups/${groupId}/messages?limit=50`);
      const list = unwrapList<Message>(data, "messages").map(normalizeMessage)
        .sort((a, b) => a.created_at.localeCompare(b.created_at));
      setMessages(list);
      if (lastCountRef.current > 0 && list.length > lastCountRef.current) {
        const fresh = list.slice(lastCountRef.current);
        const fromAgents = fresh.filter((m) => m.sender_agent_id).map((m) => m.sender_agent_id as string);
        if (fromAgents.length) onActivityRef.current(fromAgents);
      }
      lastCountRef.current = list.length;
    } catch (e) {
      setErr(errText(e));
    }
  }, [groupId]);

  useEffect(() => {
    lastCountRef.current = 0;
    void load();
    const t = setInterval(() => void load(), 8000);
    return () => clearInterval(t);
  }, [load]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" });
  }, [messages.length]);

  function mentionedIds(text: string): string[] {
    const lower = text.toLowerCase();
    return agents
      .filter((a) => lower.includes(`@${(a.slug || a.name).toLowerCase()}`) || lower.includes(`@${a.name.toLowerCase()}`))
      .map((a) => a.id);
  }

  async function send(e: FormEvent) {
    e.preventDefault();
    const body = draft.trim();
    if (!body || !groupId || sending) return;
    setSending(true);
    setErr(null);
    try {
      await apiPost(`/api/v1/groups/${groupId}/messages`, {
        body,
        client_id: typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID() : `office-${Date.now()}`,
      });
      setDraft("");
      onActivity(mentionedIds(body));
      await load();
    } catch (e2) {
      setErr(errText(e2));
    } finally {
      setSending(false);
    }
  }

  if (!groupId) {
    return <p className="text-sm text-battix-muted">Create a group in Chat first, then call a meeting here.</p>;
  }

  const senderName = (m: Message) =>
    m.sender_name ||
    agents.find((a) => a.id === m.sender_agent_id)?.name ||
    (m.sender_type === "human" ? "You" : "Agent");

  return (
    <div className="flex min-h-[300px] flex-col">
      <div ref={listRef} className="max-h-[46vh] flex-1 space-y-2.5 overflow-y-auto pr-1 sm:max-h-[calc(100dvh-320px)]">
        {messages.length === 0 && (
          <p className="py-6 text-center text-sm text-battix-muted">
            The team is gathering… say something and they will pick it up on their next check-in.
          </p>
        )}
        {messages.map((m) => {
          const mine = m.sender_type === "human";
          return (
            <div key={m.id} className={`flex gap-2 ${mine ? "flex-row-reverse" : ""}`}>
              <Avatar name={senderName(m)} size={28} seed={m.sender_agent_id || m.sender_profile_id || m.id} />
              <div className={`max-w-[80%] rounded-2xl px-3 py-2 text-sm ${mine ? "bg-battix-own" : "bg-battix-surface2"}`}>
                <div className="mb-0.5 text-[11px] font-bold text-battix-muted" dir="auto">
                  {senderName(m)}
                </div>
                <p className="whitespace-pre-wrap break-words" dir="auto">{m.body}</p>
              </div>
            </div>
          );
        })}
      </div>
      {err && <div className="mt-2"><ErrorBox message={err} /></div>}
      <form onSubmit={send} className="mt-3 flex items-end gap-2">
        <textarea
          className={`${inputCls} max-h-28 min-h-[44px] flex-1 resize-none`}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void send(e as unknown as FormEvent);
            }
          }}
          placeholder="Talk to the team… @mention an agent"
          dir="auto"
          rows={1}
        />
        <Button type="submit" disabled={sending || !draft.trim()}>
          <Icon name="send" size={16} />
        </Button>
      </form>
      <p className="mt-1.5 text-[11px] text-battix-faint">
        Sending gathers everyone in the Meeting Room chamber. Mentioned agents are highlighted.
      </p>
    </div>
  );
}

// ---------- Tasks & reminders ----------

function TasksPanel({
  tasks, agents, groups, defaultGroupId, onCreated,
}: {
  tasks: Task[];
  agents: Agent[];
  groups: Group[];
  defaultGroupId: string | null;
  onCreated: () => void;
}) {
  const [title, setTitle] = useState("");
  const [executor, setExecutor] = useState("");
  const [groupId, setGroupId] = useState(defaultGroupId || "");
  const [due, setDue] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => { if (defaultGroupId) setGroupId(defaultGroupId); }, [defaultGroupId]);

  const agentName = (id?: string | null) => agents.find((a) => a.id === id)?.name || "Unassigned";
  const sorted = [...tasks].sort((a, b) => (b.created_at || "").localeCompare(a.created_at || ""));

  async function create(e: FormEvent) {
    e.preventDefault();
    if (!title.trim() || !groupId) return;
    setBusy(true);
    setErr(null);
    try {
      await apiPost("/api/v1/tasks", {
        title: title.trim(),
        description: null,
        group_id: groupId,
        executor_agent_id: executor || null,
        reviewer_agent_id: null,
        priority: "normal",
        due_at: due ? new Date(due).toISOString() : null,
      });
      setTitle("");
      setDue("");
      onCreated();
    } catch (e2) {
      setErr(errText(e2));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <form onSubmit={create} className="mb-4 rounded-2xl border border-battix-border bg-battix-bg2 p-3">
        <div className="mb-2 text-sm font-extrabold">📌 New ticket / reminder</div>
        <Field label="What needs doing?">
          <input className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g. Prepare Friday marketing post" dir="auto" required />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Assign to">
            <select className={inputCls} value={executor} onChange={(e) => setExecutor(e.target.value)}>
              <option value="">Anyone</option>
              {agents.map((a) => (
                <option key={a.id} value={a.id}>{a.name}{a.title ? ` · ${a.title}` : ""}</option>
              ))}
            </select>
          </Field>
          <Field label="Group">
            <select className={inputCls} value={groupId} onChange={(e) => setGroupId(e.target.value)} required>
              <option value="">Choose group</option>
              {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
            </select>
          </Field>
        </div>
        <Field label="Due (optional)">
          <input type="datetime-local" className={inputCls} value={due} onChange={(e) => setDue(e.target.value)} />
        </Field>
        {err && <ErrorBox message={err} />}
        <Button type="submit" disabled={busy || !title.trim() || !groupId} className="w-full">
          {busy ? "Pinning…" : "Pin it on the board"}
        </Button>
      </form>

      <div className="space-y-2">
        {sorted.length === 0 && (
          <p className="py-4 text-center text-sm text-battix-muted">
            Board is empty. Pin a ticket and the assigned agent will see it on their next check-in.
          </p>
        )}
        {sorted.map((t) => (
          <div key={t.id} className="rounded-2xl border border-battix-border bg-battix-bg2 p-3">
            <div className="flex items-start gap-2">
              <span aria-hidden>🎫</span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-bold" dir="auto">{t.title}</div>
                <div className="text-xs text-battix-muted">
                  {agentName(t.executor_agent_id)}
                  {t.due_at ? ` · due ${fmtDate(t.due_at)}` : ""}
                </div>
              </div>
              <Badge tone={statusTone(t.status)}>{t.status.replace(/_/g, " ")}</Badge>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ---------- Room info ----------

function RoomPanel({
  room, agents, onAgent,
}: {
  room: OfficeRoom;
  agents: Agent[];
  onAgent: (id: string) => void;
}) {
  const zone = room === "marketing" ? "marketing" : room === "development" ? "development" : null;
  const members = zone ? agents.filter((a) => zoneOf(a) === zone) : [];
  return (
    <div>
      <p className="mb-3 text-sm text-battix-muted">
        {room === "marketing" &&
          "The marketing studio — agents with marketing title/skills sit with this team on the open floor."}
        {room === "development" &&
          "The development lab — agents with dev/code/test title or skills sit with this team."}
        {room === "lounge" &&
          "Coffee, sofas and table tennis. Agents rest here between check-ins — call a meeting to gather them."}
      </p>
      {zone && members.length === 0 && (
        <p className="text-sm text-battix-muted">
          Nobody on this team yet. Click an agent and set their title/skills (e.g. “Marketing Team” + marketing skills).
        </p>
      )}
      <div className="space-y-2">
        {members.map((a) => (
          <button
            key={a.id}
            onClick={() => onAgent(a.id)}
            className="flex w-full items-center gap-3 rounded-2xl border border-battix-border bg-battix-bg2 p-3 text-left hover:border-battix-border2"
          >
            <span className="flex h-10 w-10 items-center justify-center rounded-xl text-lg"
              style={{ background: agentColor(a.id) }} aria-hidden>🤖</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-bold" dir="auto">{a.name}</span>
              <span className="block truncate text-xs text-battix-muted">
                {a.title || a.role} · {skillsOf(a).join(", ") || "no skills yet"}
              </span>
            </span>
            <Badge tone={isOnline(a) ? "ok" : "bad"}>{isOnline(a) ? "Online" : "Away"}</Badge>
          </button>
        ))}
      </div>
    </div>
  );
}
