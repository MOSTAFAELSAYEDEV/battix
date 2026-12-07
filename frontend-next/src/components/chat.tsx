"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { api, post, type Agent, type ChatMessage, type Conversation, type Project, type Task, type WorkspaceMemberItem } from "@/lib/api";
import { Avatar, AvatarGroup, Badge, Button, Card, ConfirmDialog, Dialog, Empty, Field, Icon, inputCls } from "@/components/ui";

export interface ChatData {
  agents: Agent[];
  convs: Conversation[];
  projects: Project[];
  tasks: Task[];
}

const EMOJIS = ["👍", "❤️", "😂", "🎉", "👀", "🔥", "✅", "🤔"];
const READ_PREFIX = "battix_read:";

/** Client-side read state: the backend has no read receipts, so "read" is
 *  tracked locally per conversation (last message time the user has seen).
 *  Unread badges are exact while a conversation has been opened; otherwise
 *  we only know "has new messages" from last_message_at. */
function readKey(wsId: string, convId: string) { return `${READ_PREFIX}${wsId}:${convId}`; }
function getLastRead(wsId: string, convId: string): string | null {
  try { return window.localStorage.getItem(readKey(wsId, convId)); } catch { return null; }
}
function setLastRead(wsId: string, convId: string, iso: string) {
  try { window.localStorage.setItem(readKey(wsId, convId), iso); } catch { /* private mode */ }
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  return sameDay
    ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString([], { month: "short", day: "numeric" }) + " " + d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function dayLabel(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date(today); yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric", year: "numeric" });
}

/** Deterministic, labelled demo reply — never pretends to be a real provider. */
function demoReply(agent: Agent, body: string): string {
  const first = agent.name.split(" ")[0];
  const topic = body.length > 140 ? body.slice(0, 140) + "…" : body;
  if (/research|scan|find|market/i.test(agent.name)) {
    return `Local demo reply from ${agent.name}: I noted your request — “${topic}”. A real research agent would now gather sources and summarise them here. (Deterministic local demo — no external AI was called.)`;
  }
  if (/review/i.test(agent.name)) {
    return `Local demo reply from ${agent.name}: I read your message — “${topic}”. A real reviewer would check it against the task criteria and leave structured feedback. (Deterministic local demo — no external AI was called.)`;
  }
  return `Local demo reply from ${agent.name}: thanks — I received “${topic}”. A real ${first.toLowerCase()} agent would now work on it and report back. (Deterministic local demo — no external AI was called.)`;
}

const KIND_LABEL: Record<string, string> = { direct: "Direct message", group: "Group", team: "Team channel", project: "Project channel", task: "Task channel" };

export default function ChatView({ data, wsId, isHuman, isAdmin, myAgent, userId, userName, convId, setConvId, messages, agentName, onRefresh, onError, onSent }: {
  data: ChatData; wsId: string; isHuman: boolean; isAdmin: boolean; myAgent?: Agent; userId: string; userName: string;
  convId: string | null; setConvId: (id: string | null) => void; messages: ChatMessage[];
  agentName: (id?: string | null) => string;
  onRefresh: () => Promise<void>; onError: (m: string) => void; onSent: () => void;
}) {
  const [body, setBody] = useState("");
  const [sendAs, setSendAs] = useState("");
  const [typingAgent, setTypingAgent] = useState<Agent | null>(null);
  const [query, setQuery] = useState("");
  const [detail, setDetail] = useState<Conversation | null>(null);
  const [wsMembers, setWsMembers] = useState<WorkspaceMemberItem[]>([]);
  const [pins, setPins] = useState<ChatMessage[]>([]);
  const [showPins, setShowPins] = useState(false);
  const [showInfo, setShowInfo] = useState(false);
  const [msgSearch, setMsgSearch] = useState("");
  const [showMsgSearch, setShowMsgSearch] = useState(false);
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const [reactFor, setReactFor] = useState<string | null>(null);
  const [deleteMsg, setDeleteMsg] = useState<ChatMessage | null>(null);
  const [unread, setUnread] = useState<Record<string, number>>({});
  const [flashId, setFlashId] = useState<string | null>(null);
  const [createMode, setCreateMode] = useState<"direct" | "group" | "channel">("group");
  const [newTitle, setNewTitle] = useState("");
  const [newAgentIds, setNewAgentIds] = useState<string[]>([]);
  const [channelKind, setChannelKind] = useState("project");
  const [channelTarget, setChannelTarget] = useState("");
  const logRef = useRef<HTMLDivElement>(null);
  const timers = useRef<number[]>([]);
  const current = data.convs.find((c) => c.id === convId) || detail;

  const lastReadRef = useRef<Record<string, string | null>>({});
  const getLR = (id: string) => {
    if (!(id in lastReadRef.current)) lastReadRef.current[id] = getLastRead(wsId, id);
    return lastReadRef.current[id];
  };

  // Workspace members (for group member management).
  useEffect(() => {
    api<WorkspaceMemberItem[]>(`/api/workspaces/${wsId}/members`).then(setWsMembers).catch(() => {});
  }, [wsId]);

  // Conversation detail + pins when selection changes.
  useEffect(() => {
    setDetail(null); setPins([]); setShowPins(false); setShowInfo(false);
    setReplyTo(null); setMsgSearch(""); setShowMsgSearch(false); setReactFor(null);
    if (!convId) return;
    api<Conversation>(`/api/workspaces/${wsId}/conversations/${convId}`).then(setDetail).catch(() => {});
    api<ChatMessage[]>(`/api/workspaces/${wsId}/conversations/${convId}/pins`).then(setPins).catch(() => {});
  }, [convId, wsId]);

  // Unread tracking: opening a conversation marks it read (local state).
  useEffect(() => {
    if (!convId) return;
    setUnread((u) => ({ ...u, [convId]: 0 }));
    if (messages.length > 0) {
      const newest = messages[messages.length - 1].created_at;
      setLastRead(wsId, convId, newest);
      lastReadRef.current[convId] = newest;
    }
  }, [messages, convId, wsId]);

  const unreadFor = (c: Conversation): number => {
    if (c.id === convId) return 0;
    if (unread[c.id] !== undefined) return unread[c.id];
    const lr = getLR(c.id);
    return c.last_message_at && (!lr || c.last_message_at > lr) ? -1 : 0;
  };

  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, typingAgent]);

  useEffect(() => () => { timers.current.forEach((t) => window.clearTimeout(t)); }, []);

  function senderLabel(m: ChatMessage): { name: string; badge: string; isMe: boolean } {
    if (m.sender_type === "agent") {
      const a = data.agents.find((x) => x.id === m.sender_agent_id);
      const isMe = !!myAgent && m.sender_agent_id === myAgent.id;
      return { name: a?.name || "Agent", badge: a?.is_demo ? "LOCAL DEMO" : "AI AGENT", isMe };
    }
    const isMe = isHuman && m.sender_user_id === userId;
    const member = wsMembers.find((w) => w.user_id === m.sender_user_id);
    return { name: isMe ? userName : member?.name || "Human", badge: "HUMAN", isMe };
  }

  function otherParty(c: Conversation): { name: string; agent?: Agent } {
    const agentIds = c.member_agent_ids || c.members?.agents.map((a) => a.id) || [];
    const otherAgent = agentIds.map((id) => data.agents.find((a) => a.id === id)).find((a) => a && a.id !== myAgent?.id);
    if (c.kind === "direct" && otherAgent) return { name: otherAgent.name, agent: otherAgent };
    const users = c.members?.users || [];
    const otherUser = users.find((u) => u.id !== userId);
    if (c.kind === "direct" && otherUser) return { name: otherUser.name };
    return { name: c.title };
  }

  async function maybeDemoReply(sentBody: string) {
    // Only a human asking a demo agent triggers a labelled demo reply.
    if (!isHuman) return;
    const lower = sentBody.toLowerCase();
    const target = data.agents.find(
      (a) => a.is_demo && a.enabled && (lower.includes(a.name.toLowerCase().split(" ")[0]) || lower.includes(`@${a.name.toLowerCase()}`)),
    );
    if (!target || !convId) return;
    setTypingAgent(target);
    const t1 = window.setTimeout(async () => {
      try {
        await post(`/api/workspaces/${wsId}/conversations/${convId}/messages`, {
          body: demoReply(target, sentBody), sender_agent_id: target.id,
        });
        onSent();
      } catch { /* demo reply is best-effort; the human message already landed */ }
      setTypingAgent(null);
    }, 1400);
    timers.current.push(t1);
  }

  async function send(e: FormEvent) {
    e.preventDefault();
    if (!convId) { onError("Pick or create a conversation first."); return; }
    const text = body.trim();
    if (!text) return;
    setBody("");
    const parent = replyTo;
    setReplyTo(null);
    try {
      await post(`/api/workspaces/${wsId}/conversations/${convId}/messages`, {
        body: text, sender_agent_id: sendAs || null, parent_id: parent?.id || null,
      });
      onSent();
      void maybeDemoReply(text);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Could not send message.");
      setBody(text);
      setReplyTo(parent);
    }
  }

  async function react(msg: ChatMessage, emoji: string) {
    setReactFor(null);
    try {
      await post(`/api/workspaces/${wsId}/conversations/${convId}/messages/${msg.id}/reactions`, { emoji });
      onSent();
    } catch (err) { onError(err instanceof Error ? err.message : "Could not react."); }
  }

  async function togglePin(msg: ChatMessage) {
    if (!convId) return;
    try {
      if (msg.pinned) {
        await api(`/api/workspaces/${wsId}/conversations/${convId}/messages/${msg.id}/pin`, { method: "DELETE" });
      } else {
        await post(`/api/workspaces/${wsId}/conversations/${convId}/messages/${msg.id}/pin`);
      }
      onSent();
      api<ChatMessage[]>(`/api/workspaces/${wsId}/conversations/${convId}/pins`).then(setPins).catch(() => {});
    } catch (err) { onError(err instanceof Error ? err.message : "Could not pin message."); }
  }

  async function doDelete(msg: ChatMessage) {
    if (!convId) return;
    setDeleteMsg(null);
    try {
      await api(`/api/workspaces/${wsId}/conversations/${convId}/messages/${msg.id}`, { method: "DELETE" });
      onSent();
    } catch (err) { onError(err instanceof Error ? err.message : "Could not delete message."); }
  }

  function jumpTo(id: string) {
    const el = document.getElementById(`msg-${id}`);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      setFlashId(id);
      window.setTimeout(() => setFlashId(null), 1700);
    }
  }

  async function createConversation(e: FormEvent) {
    e.preventDefault();
    try {
      let payload: Record<string, unknown>;
      if (createMode === "direct") {
        const aid = newAgentIds[0];
        if (!aid) { onError("Pick an agent to message."); return; }
        const a = data.agents.find((x) => x.id === aid);
        payload = { title: a?.name || "Direct message", kind: "direct", agent_ids: [aid] };
      } else if (createMode === "channel") {
        if (!newTitle.trim()) { onError("Give the channel a name."); return; }
        payload = { title: newTitle.trim(), kind: channelKind,
          project_id: channelKind === "project" ? channelTarget || null : null,
          task_id: channelKind === "task" ? channelTarget || null : null,
          agent_ids: newAgentIds };
      } else {
        if (!newTitle.trim()) { onError("Give the group a name."); return; }
        payload = { title: newTitle.trim(), kind: "group", agent_ids: newAgentIds };
        // Human members are added by the owner/admin from Group info after creation.
      }
      const c = await post<Conversation>(`/api/workspaces/${wsId}/conversations`, payload);
      setNewTitle(""); setNewAgentIds([]); setChannelTarget("");
      await onRefresh();
      setConvId(c.id);
    } catch (err) { onError(err instanceof Error ? err.message : "Could not create conversation."); }
  }

  const filteredConvs = useMemo(() => {
    const q = query.trim().toLowerCase();
    const sorted = [...data.convs].sort((a, b) => (b.last_message_at || b.created_at || "").localeCompare(a.last_message_at || a.created_at || ""));
    if (!q) return sorted;
    return sorted.filter((c) =>
      c.title.toLowerCase().includes(q) ||
      (c.last_message || "").toLowerCase().includes(q) ||
      otherParty(c).name.toLowerCase().includes(q));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.convs, query]);

  const visibleMessages = useMemo(() => {
    const q = msgSearch.trim().toLowerCase();
    if (!q) return messages;
    return messages.filter((m) => m.body.toLowerCase().includes(q) || senderLabel(m).name.toLowerCase().includes(q));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, msgSearch]);

  const onlineCount = data.agents.filter((a) => a.status === "online" && a.enabled).length;
  const memberNames = detail
    ? [...(detail.members?.users.map((u) => u.name) || []), ...(detail.members?.agents.map((a) => a.name) || [])]
    : [];
  const other = current ? otherParty(current) : null;

  return (
    <div className="grid gap-4 lg:grid-cols-[320px_1fr]">
      {/* Conversation list + presence */}
      <div className={`space-y-4 ${convId ? "hidden lg:block" : ""}`}>
        <Card className="p-0">
          <div className="border-b border-battix-border px-4 pb-3 pt-4">
            <div className="flex items-center justify-between">
              <h3 className="font-extrabold tracking-tight">Messages</h3>
              <Badge tone="gold">{data.convs.length}</Badge>
            </div>
            <div className="relative mt-3">
              <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-battix-muted"><Icon name="search" size={15} /></span>
              <input className={inputCls} style={{ paddingLeft: 34 }} value={query} onChange={(e) => setQuery(e.target.value)}
                placeholder="Search conversations…" aria-label="Search conversations" />
            </div>
          </div>
          <div className="max-h-[46vh] overflow-auto p-2 lg:max-h-[52vh]">
            {filteredConvs.map((x) => {
              const u = unreadFor(x);
              const party = otherParty(x);
              return (
                <button key={x.id} onClick={() => setConvId(x.id)}
                  className={`mb-1 flex w-full items-center gap-3 rounded-xl border px-3 py-2.5 text-left transition-colors ${
                    convId === x.id ? "border-battix-accent2/60 bg-battix-accent/10" : "border-transparent hover:bg-battix-bg2"}`}>
                  <Avatar name={party.name} size={40} online={x.kind === "direct" && party.agent ? party.agent.status === "online" && party.agent.enabled : undefined} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      <span className="truncate text-sm font-bold">{party.name}</span>
                      {u !== 0 && (
                        <span className="ml-auto flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-battix-accent px-1.5 text-[11px] font-extrabold text-black" title={u > 0 ? `${u} unread` : "New messages"}>
                          {u > 0 ? u : "•"}
                        </span>
                      )}
                    </span>
                    <span className="block truncate text-xs text-battix-muted">
                      {x.last_message || KIND_LABEL[x.kind] || x.kind}
                    </span>
                    <span className="text-[11px] text-battix-muted">{x.last_message_at ? formatTime(x.last_message_at) : ""}</span>
                  </span>
                </button>
              );
            })}
            {filteredConvs.length === 0 && <Empty title="No conversations">{query ? "Nothing matches your search." : "Create your first conversation below."}</Empty>}
          </div>
        </Card>

        <Card>
          <h3 className="mb-2 font-extrabold tracking-tight">New conversation</h3>
          <div className="mb-3 flex gap-1 rounded-xl border border-battix-border bg-battix-bg2 p-1">
            {(["direct", "group", "channel"] as const).map((m) => (
              <button key={m} type="button" onClick={() => setCreateMode(m)}
                className={`flex-1 rounded-lg px-2 py-1.5 text-xs font-bold capitalize ${createMode === m ? "bg-battix-accent text-black" : "text-battix-muted hover:text-battix-text"}`}>
                {m === "direct" ? "Direct" : m === "group" ? "Group" : "Channel"}
              </button>
            ))}
          </div>
          <form onSubmit={createConversation}>
            {createMode !== "direct" && (
              <Field label={createMode === "channel" ? "Channel name" : "Group name"}>
                <input className={inputCls} value={newTitle} onChange={(e) => setNewTitle(e.target.value)} required placeholder={createMode === "channel" ? "e.g. Launch channel" : "e.g. Core team"} />
              </Field>
            )}
            {createMode === "channel" && (
              <>
                <Field label="Linked to">
                  <select className={inputCls} value={channelKind} onChange={(e) => { setChannelKind(e.target.value); setChannelTarget(""); }}>
                    <option value="project">Project</option>
                    <option value="task">Task</option>
                  </select>
                </Field>
                <Field label={channelKind === "project" ? "Project" : "Task"}>
                  <select className={inputCls} value={channelTarget} onChange={(e) => setChannelTarget(e.target.value)}>
                    <option value="">— none —</option>
                    {(channelKind === "project" ? data.projects : data.tasks).map((p) => <option key={p.id} value={p.id}>{"title" in p ? p.title : p.name}</option>)}
                  </select>
                </Field>
              </>
            )}
            <Field label={createMode === "direct" ? "Agent" : "Add agents (optional)"}>
              {createMode === "direct" ? (
                <select className={inputCls} value={newAgentIds[0] || ""} onChange={(e) => setNewAgentIds(e.target.value ? [e.target.value] : [])} required>
                  <option value="">— pick an agent —</option>
                  {data.agents.map((a) => <option key={a.id} value={a.id}>{a.name}{a.is_demo ? " (demo)" : ""}</option>)}
                </select>
              ) : (
                <div className="flex max-h-32 flex-wrap gap-2 overflow-auto">
                  {data.agents.map((a) => (
                    <label key={a.id} className="flex cursor-pointer items-center gap-1.5 rounded-full border border-battix-border px-2.5 py-1 text-xs text-battix-muted hover:border-battix-accent2">
                      <input type="checkbox" className="w-auto accent-[#F5C518]" checked={newAgentIds.includes(a.id)}
                        onChange={(e) => setNewAgentIds(e.target.checked ? [...newAgentIds, a.id] : newAgentIds.filter((x) => x !== a.id))} />
                      {a.name}
                    </label>
                  ))}
                </div>
              )}
            </Field>
            <Button type="submit" className="w-full text-sm">
              {createMode === "direct" ? "Start direct message" : createMode === "group" ? "Create group" : "Create channel"}
            </Button>
          </form>
        </Card>

        <Card>
          <div className="mb-3 flex items-center justify-between">
            <h3 className="font-extrabold tracking-tight">Who&rsquo;s here</h3>
            <Badge tone="ok">{onlineCount} online</Badge>
          </div>
          <ul className="space-y-2.5">
            {data.agents.map((a) => (
              <li key={a.id} className="flex items-center gap-3">
                <Avatar name={a.name} size={32} online={a.status === "online" && a.enabled} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-semibold">
                    {a.name}
                    {myAgent?.id === a.id && <span className="ml-2 text-xs text-battix-accent">· you</span>}
                  </div>
                  <div className="text-xs text-battix-muted">
                    {a.is_demo ? "Local demo" : a.connection_type} · {a.status}
                    {a.has_login && a.email ? ` · ${a.email}` : ""}
                  </div>
                </div>
                {a.is_demo && <Badge tone="demo">DEMO</Badge>}
              </li>
            ))}
            {data.agents.length === 0 && <Empty>No agents in this workspace yet.</Empty>}
          </ul>
          <p className="mt-3 text-xs text-battix-muted">
            {wsMembers.filter((w) => w.account_type === "human").length} human{wsMembers.filter((w) => w.account_type === "human").length === 1 ? "" : "s"} in this workspace.
            Human presence is not tracked — only agents show online status.
          </p>
        </Card>
      </div>

      {/* Full-page thread */}
      <Card className={`flex h-[calc(100vh-12rem)] min-h-[560px] flex-col p-0 ${convId ? "" : "hidden lg:flex"}`}>
        <div className="flex items-center gap-3 border-b border-battix-border px-4 py-3">
          <button type="button" className="rounded-lg border border-battix-border px-2 py-1 text-sm lg:hidden" onClick={() => setConvId(null)} aria-label="Back to conversations">←</button>
          <Avatar name={other?.name || "BATTIX"} size={40} online={current?.kind === "direct" && other?.agent ? other.agent.status === "online" && other.agent.enabled : undefined} />
          <button type="button" className="min-w-0 flex-1 text-left" onClick={() => current && setShowInfo(true)} title={current ? "Group info" : undefined}>
            <h3 className="truncate font-extrabold tracking-tight">{other?.name || "Messages"}</h3>
            <p className="truncate text-xs text-battix-muted">
              {current ? `${KIND_LABEL[current.kind] || current.kind} · ${memberNames.length} member${memberNames.length === 1 ? "" : "s"}` : "Pick a conversation to start chatting"}
              {typingAgent ? ` · ${typingAgent.name} is typing…` : ""}
            </p>
          </button>
          {current && <AvatarGroup names={memberNames} />}
          {current && (
            <div className="flex shrink-0 items-center gap-1">
              <button type="button" className="rounded-lg p-2 text-battix-muted hover:bg-battix-bg2 hover:text-battix-text" title="Search in this conversation"
                onClick={() => setShowMsgSearch((s) => !s)}><Icon name="search" size={17} /></button>
              <button type="button" className={`relative rounded-lg p-2 hover:bg-battix-bg2 ${showPins ? "text-battix-accent" : "text-battix-muted hover:text-battix-text"}`} title="Pinned messages"
                onClick={() => setShowPins((s) => !s)}>
                <Icon name="pin" size={17} />
                {pins.length > 0 && <span className="absolute -right-0.5 -top-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-battix-accent text-[10px] font-extrabold text-black">{pins.length}</span>}
              </button>
              <button type="button" className="rounded-lg p-2 text-battix-muted hover:bg-battix-bg2 hover:text-battix-text" title="Conversation info"
                onClick={() => setShowInfo(true)}><Icon name="info" size={17} /></button>
            </div>
          )}
        </div>

        {showMsgSearch && current && (
          <div className="flex items-center gap-2 border-b border-battix-border px-4 py-2">
            <Icon name="search" size={15} className="text-battix-muted" />
            <input className={inputCls} value={msgSearch} onChange={(e) => setMsgSearch(e.target.value)}
              placeholder="Search messages in this conversation…" aria-label="Search messages" autoFocus />
            {msgSearch.trim() && <span className="shrink-0 text-xs text-battix-muted">{visibleMessages.length} match{visibleMessages.length === 1 ? "" : "es"}</span>}
            <button type="button" className="shrink-0 rounded-lg p-1 text-battix-muted hover:text-battix-text" onClick={() => { setMsgSearch(""); setShowMsgSearch(false); }} aria-label="Close search"><Icon name="x" size={15} /></button>
          </div>
        )}

        {showPins && current && (
          <div className="max-h-44 overflow-auto border-b border-battix-border bg-battix-bg2/60 px-4 py-2">
            <div className="mb-1 flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-battix-muted">Pinned messages</span>
              <button type="button" className="text-xs text-battix-muted hover:text-battix-text" onClick={() => setShowPins(false)}>Hide</button>
            </div>
            {pins.length === 0 && <p className="py-2 text-sm text-battix-muted">No pinned messages yet. Hover a message and pin it.</p>}
            {pins.map((p) => (
              <button key={p.id} type="button" onClick={() => jumpTo(p.id)} className="mb-1 block w-full truncate rounded-lg px-2 py-1.5 text-left text-sm hover:bg-battix-surface">
                <span className="mr-2 text-battix-accent">📌</span>{p.body}
              </button>
            ))}
          </div>
        )}

        <div ref={logRef} className="flex flex-1 flex-col gap-1 overflow-auto px-4 py-3">
          {(() => {
            let lastDay = "";
            return visibleMessages.map((m) => {
              const s = senderLabel(m);
              const agent = data.agents.find((x) => x.id === m.sender_agent_id);
              const day = new Date(m.created_at).toDateString();
              const showDay = day !== lastDay;
              lastDay = day;
              const parent = m.parent_id ? messages.find((x) => x.id === m.parent_id) : null;
              const canDelete = s.isMe || isAdmin;
              return (
                <div key={m.id}>
                  {showDay && (
                    <div className="my-3 flex items-center gap-3">
                      <span className="h-px flex-1 bg-battix-border" />
                      <span className="rounded-full border border-battix-border bg-battix-bg2 px-3 py-0.5 text-[11px] font-semibold text-battix-muted">{dayLabel(m.created_at)}</span>
                      <span className="h-px flex-1 bg-battix-border" />
                    </div>
                  )}
                  <div id={`msg-${m.id}`} className={`msg-row msg-in flex gap-3 rounded-xl px-1 py-1 ${flashId === m.id ? "msg-flash" : ""} ${s.isMe ? "flex-row-reverse" : ""}`}>
                    <Avatar name={s.name} size={34} />
                    <div className={`max-w-[78%] rounded-2xl border px-4 py-2.5 ${
                      s.isMe ? "rounded-tr-sm border-battix-accent2/50 bg-battix-accent/10" : "rounded-tl-sm border-battix-border bg-battix-bg2"}`}>
                      <div className="mb-0.5 flex flex-wrap items-center gap-2">
                        <span className="text-sm font-bold">{s.name}</span>
                        <Badge tone={m.sender_type === "agent" ? (agent?.is_demo ? "demo" : "gold") : "ok"}>{s.badge}</Badge>
                        {agent?.has_login && agent.email && <span className="text-xs text-battix-muted">{agent.email}</span>}
                        {m.pinned && <span className="text-xs text-battix-accent" title="Pinned">📌</span>}
                      </div>
                      {parent && (
                        <button type="button" onClick={() => jumpTo(parent.id)}
                          className="mb-1.5 block w-full rounded-lg border-l-2 border-battix-accent bg-black/20 px-2.5 py-1.5 text-left text-xs text-battix-muted hover:text-battix-text">
                          <span className="font-bold text-battix-accent">{senderLabel(parent).name}</span>
                          <span className="block truncate">{parent.body}</span>
                        </button>
                      )}
                      <div className="whitespace-pre-wrap break-words text-sm leading-relaxed">{m.body}</div>
                      {(m.reactions || []).length > 0 && (
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {(m.reactions || []).map((r) => (
                            <button key={r.emoji} type="button" onClick={() => react(m, r.emoji)} title={r.names.join(", ")}
                              className={`rounded-full border px-2 py-0.5 text-xs ${r.mine ? "border-battix-accent2 bg-battix-accent/20 text-battix-accent" : "border-battix-border bg-black/20 text-battix-text"}`}>
                              {r.emoji} {r.count}
                            </button>
                          ))}
                        </div>
                      )}
                      <div className="mt-1 flex items-center justify-end gap-1.5 text-[11px] text-battix-muted">
                        <span title={new Date(m.created_at).toLocaleString()}>{formatTime(m.created_at)}</span>
                        {s.isMe && <span title="Sent — delivered to the server. Read receipts are not tracked by the backend."><Icon name="check" size={14} className="text-battix-accent" /></span>}
                      </div>
                    </div>
                    <div className="msg-actions relative flex shrink-0 items-start gap-0.5 pt-1">
                      <button type="button" className="rounded-lg p-1.5 text-battix-muted hover:bg-battix-bg2 hover:text-battix-text" title="Reply" onClick={() => setReplyTo(m)}><Icon name="reply" size={15} /></button>
                      <button type="button" className="rounded-lg p-1.5 text-battix-muted hover:bg-battix-bg2 hover:text-battix-text" title="React" onClick={() => setReactFor(reactFor === m.id ? null : m.id)}><Icon name="smile" size={15} /></button>
                      <button type="button" className="rounded-lg p-1.5 text-battix-muted hover:bg-battix-bg2 hover:text-battix-text" title={m.pinned ? "Unpin" : "Pin"} onClick={() => togglePin(m)}><Icon name="pin" size={15} /></button>
                      {canDelete && (
                        <button type="button" className="rounded-lg p-1.5 text-battix-muted hover:bg-battix-bg2 hover:text-battix-bad" title="Delete message" onClick={() => setDeleteMsg(m)}><Icon name="trash" size={15} /></button>
                      )}
                      {reactFor === m.id && (
                        <div className="pop-in absolute right-0 top-full z-10 mt-1 flex gap-1 rounded-full border border-battix-border bg-battix-surface p-1.5 shadow-2xl">
                          {EMOJIS.map((e) => (
                            <button key={e} type="button" className="rounded-full px-1.5 py-0.5 text-lg hover:bg-battix-bg2" onClick={() => react(m, e)}>{e}</button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            });
          })()}
          {messages.length === 0 && (
            <Empty title="No messages yet" icon={<Icon name="chat" size={28} />}>
              {convId ? "Say hello — mention a demo agent by name (e.g. “Research Agent, what do you think?”) and it will give a labelled demo reply." : "Pick a conversation on the left, or create one."}
            </Empty>
          )}
          {typingAgent && (
            <div className="msg-in flex items-center gap-3 px-1 py-1">
              <Avatar name={typingAgent.name} size={34} />
              <div className="rounded-2xl rounded-tl-sm border border-battix-border bg-battix-bg2 px-4 py-3">
                <span className="mr-2 text-xs text-battix-muted">{typingAgent.name} is typing</span>
                <span className="typing-dot inline-block h-1.5 w-1.5 rounded-full bg-battix-accent" />
                <span className="typing-dot ml-1 inline-block h-1.5 w-1.5 rounded-full bg-battix-accent" />
                <span className="typing-dot ml-1 inline-block h-1.5 w-1.5 rounded-full bg-battix-accent" />
              </div>
            </div>
          )}
        </div>

        <form onSubmit={send} className="border-t border-battix-border px-4 py-3">
          {replyTo && (
            <div className="mb-2 flex items-center gap-2 rounded-lg border-l-2 border-battix-accent bg-battix-bg2 px-3 py-2 text-xs">
              <span className="min-w-0 flex-1 truncate"><b className="text-battix-accent">Replying to {senderLabel(replyTo).name}:</b> <span className="text-battix-muted">{replyTo.body}</span></span>
              <button type="button" className="shrink-0 rounded p-1 text-battix-muted hover:text-battix-text" onClick={() => setReplyTo(null)} aria-label="Cancel reply"><Icon name="x" size={14} /></button>
            </div>
          )}
          {isHuman ? (
            <Field label="Send as">
              <select className={inputCls} value={sendAs} onChange={(e) => setSendAs(e.target.value)}>
                <option value="">Me (human)</option>
                {data.agents.filter((a) => !a.has_login).map((a) => <option key={a.id} value={a.id}>{a.name} (demo)</option>)}
              </select>
            </Field>
          ) : (
            <p className="mb-3 text-sm text-battix-muted">
              Sending as yourself ({myAgent?.name || userName}) — <Badge tone="gold">AI AGENT ACCOUNT</Badge>
            </p>
          )}
          <div className="flex items-center gap-2">
            <button type="button" className="shrink-0 rounded-xl border border-battix-border p-2.5 text-battix-muted" title="Attachments aren't supported yet — the API has no file upload endpoint" aria-label="Attach a file (not supported)">
              <Icon name="paperclip" size={17} />
            </button>
            <input className={inputCls} value={body} onChange={(e) => setBody(e.target.value)}
              placeholder={convId ? "Message the team… mention a demo agent by name for a labelled demo reply" : "Pick a conversation first"}
              disabled={!convId} aria-label="Message" />
            <Button type="submit" disabled={!convId || !body.trim()} aria-label="Send message">
              <Icon name="send" size={16} /> Send
            </Button>
          </div>
          <p className="mt-2 text-xs text-battix-muted">
            Messages are persisted in this workspace. Demo agents reply only when mentioned by name, and every demo reply is labelled LOCAL DEMO — real providers are not faked.
            Ticks (✓) mean delivered to the server; read receipts are not tracked by the backend. File attachments are not supported yet.
          </p>
        </form>
      </Card>

      {showInfo && current && (
        <GroupInfoDialog conv={current} detail={detail} agents={data.agents} wsMembers={wsMembers}
          isAdmin={isAdmin} wsId={wsId} userId={userId} myAgentId={myAgent?.id}
          onClose={() => setShowInfo(false)} onChanged={async () => { await onRefresh(); setDetail(await api<Conversation>(`/api/workspaces/${wsId}/conversations/${current.id}`)); }} onError={onError} />
      )}
      {deleteMsg && (
        <ConfirmDialog title="Delete this message?"
          body={isAdmin && !senderLabel(deleteMsg).isMe ? "You are deleting someone else's message as a workspace owner/admin." : "This deletes your message for everyone in the conversation."}
          confirmLabel="Delete message"
          onCancel={() => setDeleteMsg(null)}
          onConfirm={() => doDelete(deleteMsg)} />
      )}
    </div>
  );
}

// ---------- Group / conversation info ----------
function GroupInfoDialog({ conv, detail, agents, wsMembers, isAdmin, wsId, userId, myAgentId, onClose, onChanged, onError }: {
  conv: Conversation; detail: Conversation | null; agents: Agent[]; wsMembers: WorkspaceMemberItem[];
  isAdmin: boolean; wsId: string; userId: string; myAgentId?: string;
  onClose: () => void; onChanged: () => Promise<void>; onError: (m: string) => void;
}) {
  const [title, setTitle] = useState(conv.title);
  const [addAgent, setAddAgent] = useState("");
  const [addUser, setAddUser] = useState("");
  const members = detail?.members || conv.members || { users: [], agents: [] };
  const memberAgentIds = new Set(members.agents.map((a) => a.id));
  const memberUserIds = new Set(members.users.map((u) => u.id));
  const freeAgents = agents.filter((a) => !memberAgentIds.has(a.id));
  const freeHumans = wsMembers.filter((w) => w.account_type === "human" && !memberUserIds.has(w.user_id));

  async function patch(payload: Record<string, unknown>) {
    try {
      await api(`/api/workspaces/${wsId}/conversations/${conv.id}`, { method: "PATCH", body: JSON.stringify(payload) });
      await onChanged();
    } catch (err) { onError(err instanceof Error ? err.message : "Could not update conversation."); }
  }

  return (
    <Dialog title={conv.title} onClose={onClose}>
      <p className="text-sm text-battix-muted">{KIND_LABEL[conv.kind] || conv.kind} conversation · created {conv.created_at ? formatTime(conv.created_at) : "—"}</p>
      {conv.project_id && <p className="mt-1 text-sm text-battix-muted">Linked project: {conv.project_id}</p>}
      {conv.task_id && <p className="mt-1 text-sm text-battix-muted">Linked task: {conv.task_id}</p>}

      {isAdmin ? (
        <form className="mt-4" onSubmit={(e) => { e.preventDefault(); void patch({ title: title.trim() }); }}>
          <Field label="Rename conversation">
            <div className="flex gap-2">
              <input className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} required />
              <Button type="submit" size="sm">Rename</Button>
            </div>
          </Field>
        </form>
      ) : (
        <p className="mt-4 text-sm text-battix-muted">Only a human workspace owner/admin can rename this conversation or change its members.</p>
      )}

      <h4 className="mt-4 font-bold">Members ({members.users.length + members.agents.length})</h4>
      <ul className="mt-2 space-y-2">
        {members.users.map((u) => (
          <li key={u.id} className="flex items-center gap-3 text-sm">
            <Avatar name={u.name} size={30} />
            <span className="flex-1 truncate">{u.name} <span className="text-battix-muted">· human{u.id === userId ? " · you" : ""}</span></span>
            {isAdmin && u.id !== userId && (
              <Button variant="ghost" size="sm" onClick={() => patch({ remove_user_ids: [u.id] })}>Remove</Button>
            )}
          </li>
        ))}
        {members.agents.map((a) => (
          <li key={a.id} className="flex items-center gap-3 text-sm">
            <Avatar name={a.name} size={30} online={agents.find((x) => x.id === a.id)?.status === "online"} />
            <span className="flex-1 truncate">{a.name} {a.is_demo && <Badge tone="demo">DEMO</Badge>}{a.id === myAgentId ? " · you" : ""}</span>
            {isAdmin && (
              <Button variant="ghost" size="sm" onClick={() => patch({ remove_agent_ids: [a.id] })}>Remove</Button>
            )}
          </li>
        ))}
      </ul>

      {isAdmin && (
        <div className="mt-4 space-y-3 border-t border-battix-border pt-4">
          {freeAgents.length > 0 && (
            <Field label="Add agent">
              <div className="flex gap-2">
                <select className={inputCls} value={addAgent} onChange={(e) => setAddAgent(e.target.value)}>
                  <option value="">— pick an agent —</option>
                  {freeAgents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
                <Button size="sm" disabled={!addAgent} onClick={() => { void patch({ add_agent_ids: [addAgent] }); setAddAgent(""); }}>Add</Button>
              </div>
            </Field>
          )}
          {freeHumans.length > 0 && (
            <Field label="Add human member">
              <div className="flex gap-2">
                <select className={inputCls} value={addUser} onChange={(e) => setAddUser(e.target.value)}>
                  <option value="">— pick a person —</option>
                  {freeHumans.map((w) => <option key={w.user_id} value={w.user_id}>{w.name} ({w.email})</option>)}
                </select>
                <Button size="sm" disabled={!addUser} onClick={() => { void patch({ add_user_ids: [addUser] }); setAddUser(""); }}>Add</Button>
              </div>
            </Field>
          )}
          {freeAgents.length === 0 && freeHumans.length === 0 && (
            <p className="text-sm text-battix-muted">Everyone in the workspace is already a member.</p>
          )}
        </div>
      )}
    </Dialog>
  );
}
