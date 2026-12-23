"use client";

import {
  useCallback, useEffect, useMemo, useRef, useState, type FormEvent,
} from "react";
import {
  Avatar, Badge, Button, Card, Dialog, Empty, ErrorBox, Field, Icon, Notice,
  SectionHeader, inputCls,
} from "@/components/ui";
import { Loading, agentStatusLabel, fmtTime, isAgentOnline } from "@/components/common";
import { apiGet, apiPost, errText, unwrapItem, unwrapList } from "@/lib/api";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/auth";
import type { Agent, Group, GroupMember, Message } from "@/lib/types";

const PAGE_SIZE = 50;
const REACTION_EMOJIS = ["👍", "✅", "😂", "🎉", "🙏", "❤️"];
const LONG_MESSAGE_CHARS = 600;

function sortAsc(msgs: Message[]): Message[] {
  return [...msgs].sort((a, b) => a.created_at.localeCompare(b.created_at));
}

function mergeMessages(prev: Message[], incoming: Message[]): Message[] {
  const byId = new Map(prev.map((m) => [m.id, m]));
  for (const m of incoming) byId.set(m.id, { ...byId.get(m.id), ...m });
  return sortAsc([...byId.values()]);
}

function relativeTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const mins = Math.floor((now.getTime() - d.getTime()) / 60000);
  if (mins < 1) return "now";
  if (mins < 60) return `${mins}m`;
  const startOfDay = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const dayDiff = Math.round((startOfDay(now) - startOfDay(d)) / 86400000);
  const time = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  if (dayDiff === 0) return time;
  if (dayDiff === 1) return `Yesterday ${time}`;
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" }) + ` ${time}`;
}

function dayLabel(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const startOfDay = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((startOfDay(now) - startOfDay(d)) / 86400000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}

function mentionLabels(mentions: unknown, names: Map<string, string>): string[] {
  if (!Array.isArray(mentions)) return [];
  const out: string[] = [];
  for (const m of mentions) {
    if (typeof m === "string") out.push(names.get(m) || m);
    else if (m && typeof m === "object") {
      const o = m as Record<string, unknown>;
      const id = (o.agent_id || o.profile_id || o.id) as string | undefined;
      const name = (o.name || o.display_name || o.slug) as string | undefined;
      out.push(name || (id ? names.get(id) || id : "mention"));
    }
  }
  return out;
}

/** Body text with @mention chips. Plain text only — no HTML. */
function MessageBody({ body, own }: { body: string; own?: boolean }) {
  const parts = body.split(/(@[\w.-]+)/g);
  return (
    <p className="whitespace-pre-wrap break-words text-[15px] leading-relaxed">
      {parts.map((p, i) =>
        p.startsWith("@") ? (
          <span
            key={i}
            className={`rounded-md px-1 py-px font-semibold ${
              own ? "bg-black/25 text-battix-accent" : "bg-battix-accent/15 text-battix-accent"
            }`}
          >
            {p}
          </span>
        ) : (
          <span key={i}>{p}</span>
        ),
      )}
    </p>
  );
}

export default function ChatView({
  groupId, onSelectGroup, onNavigate,
}: {
  groupId: string | null;
  onSelectGroup: (id: string | null) => void;
  onNavigate: (view: string) => void;
}) {
  const { profile, user, isOwner } = useAuth();
  const [groups, setGroups] = useState<Group[]>([]);
  const [groupsLoading, setGroupsLoading] = useState(true);
  const [groupsError, setGroupsError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [showCreate, setShowCreate] = useState(false);

  const [messages, setMessages] = useState<Message[]>([]);
  const [msgsLoading, setMsgsLoading] = useState(false);
  const [msgsError, setMsgsError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const nextBeforeRef = useRef<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [draft, setDraft] = useState("");
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [msgSearch, setMsgSearch] = useState("");
  const [showMsgSearch, setShowMsgSearch] = useState(false);
  const [showMembers, setShowMembers] = useState(false);
  const [members, setMembers] = useState<GroupMember[]>([]);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [readersFor, setReadersFor] = useState<Message | null>(null);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const longPressRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Messages newer than this (captured before we mark read) get a NEW badge.
  const [newSince, setNewSince] = useState<string | null>(null);

  const [agents, setAgents] = useState<Agent[]>([]);
  const [names, setNames] = useState<Map<string, string>>(new Map());
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);

  const activeGroup = groups.find((g) => g.id === groupId) || null;
  const pinnedCount = messages.filter((m) => m.pinned_at && !m.deleted_at).length;
  const memberAgents = useMemo(
    () => members.map((m) => m.agent).filter((a): a is Agent => !!a),
    [members],
  );
  const agentCount = memberAgents.length;
  const personCount = members.filter((m) => m.member_type === "human").length;
  const agentById = useMemo(() => {
    const map = new Map<string, Agent>();
    for (const a of agents) map.set(a.id, a);
    for (const a of memberAgents) map.set(a.id, a);
    return map;
  }, [agents, memberAgents]);

  const loadGroups = useCallback(async () => {
    try {
      const data = await apiGet("/api/v1/groups");
      setGroups(unwrapList<Group>(data, "groups"));
      setGroupsError(null);
    } catch (e) {
      setGroupsError(errText(e));
    } finally {
      setGroupsLoading(false);
    }
  }, []);

  useEffect(() => { void loadGroups(); }, [loadGroups]);

  // Name directory + agent list (owner/admin endpoint, RLS fallback).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const map = new Map<string, string>();
      if (profile) map.set(profile.id, profile.display_name);
      let agentList: Agent[] = [];
      try {
        agentList = unwrapList<Agent>(await apiGet("/api/v1/agents"), "agents");
      } catch { /* owner/admin-only; try table below */ }
      if (supabase) {
        try {
          const { data } = await supabase.from("profiles").select("id, display_name");
          for (const p of data || []) map.set(p.id as string, p.display_name as string);
        } catch { /* cosmetic */ }
        if (agentList.length === 0) {
          try {
            const { data } = await supabase
              .from("agents")
              .select("id, name, slug, role, title, disabled, owner_profile_id, checkin_interval_minutes, last_checkin_at, last_inbox_at");
            if (data) agentList = data as Agent[];
          } catch { /* ignore */ }
        }
      }
      for (const a of agentList) map.set(a.id, a.name);
      if (!cancelled) { setAgents(agentList); setNames(map); }
    })();
    return () => { cancelled = true; };
  }, [profile]);

  const fetchPage = useCallback(
    async (gid: string, before?: string): Promise<{ messages: Message[]; nextBefore: string | null }> => {
      const q = new URLSearchParams({ limit: String(PAGE_SIZE) });
      if (before) q.set("before", before);
      const data = (await apiGet(`/api/v1/groups/${gid}/messages?${q.toString()}`)) as {
        messages?: Message[];
        next_before?: string | null;
      };
      return {
        messages: sortAsc(unwrapList<Message>(data, "messages")),
        nextBefore: typeof data?.next_before === "string" ? data.next_before : null,
      };
    },
    [],
  );
  const fetchLatest = useCallback(
    async (gid: string): Promise<Message[]> => (await fetchPage(gid)).messages,
    [fetchPage],
  );

  const loadMembers = useCallback(async (gid: string) => {
    try {
      const data = await apiGet(`/api/v1/groups/${gid}/members`);
      setMembers(unwrapList<GroupMember>(data, "members"));
    } catch {
      setMembers([]);
    }
  }, []);

  // Load messages + members for the selected group; mark read.
  useEffect(() => {
    if (!groupId) { setMessages([]); setMembers([]); return; }
    let cancelled = false;
    setMsgsLoading(true);
    setMsgsError(null);
    setReplyTo(null);
    setMenuFor(null);
    setMsgSearch("");
    stickToBottom.current = true;
    const grp = groups.find((g) => g.id === groupId);
    setNewSince(grp?.membership?.last_read_at ?? null);
    void loadMembers(groupId);
    fetchPage(groupId)
      .then(({ messages: msgs, nextBefore }) => {
        if (cancelled) return;
        setMessages(msgs);
        nextBeforeRef.current = nextBefore;
        setHasMore(nextBefore !== null);
        void apiPost(`/api/v1/groups/${groupId}/read`).catch(() => {});
      })
      .catch((e) => { if (!cancelled) setMsgsError(errText(e)); })
      .finally(() => { if (!cancelled) setMsgsLoading(false); });
    return () => { cancelled = true; };
    // groups intentionally read once per selection for the NEW baseline
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupId, fetchPage, loadMembers]);

  // Realtime + 15s polling fallback (also refreshes reactions/read counts).
  useEffect(() => {
    if (!groupId) return;
    let channel: ReturnType<NonNullable<typeof supabase>["channel"]> | null = null;
    if (supabase) {
      channel = supabase
        .channel(`battix-messages-${groupId}`)
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "messages", filter: `group_id=eq.${groupId}` },
          (payload) => {
            const row = (payload.new && Object.keys(payload.new).length ? payload.new : payload.old) as Message;
            if (!row?.id) return;
            if (payload.eventType === "DELETE") {
              setMessages((prev) => prev.filter((m) => m.id !== row.id));
            } else {
              setMessages((prev) => mergeMessages(prev, [row]));
            }
          },
        )
        .subscribe();
    }
    const timer = setInterval(() => {
      fetchLatest(groupId)
        .then((msgs) => setMessages((prev) => mergeMessages(prev, msgs)))
        .catch(() => {});
      void loadMembers(groupId);
    }, 15000);
    return () => {
      clearInterval(timer);
      if (channel && supabase) void supabase.removeChannel(channel);
    };
  }, [groupId, fetchLatest, loadMembers]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  // Close message menu on outside click / Escape.
  useEffect(() => {
    if (!menuFor) return;
    const close = () => setMenuFor(null);
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    document.addEventListener("click", close);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("click", close);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuFor]);

  async function loadOlder() {
    if (!groupId || messages.length === 0 || loadingOlder || !nextBeforeRef.current) return;
    setLoadingOlder(true);
    try {
      const { messages: older, nextBefore } = await fetchPage(groupId, nextBeforeRef.current);
      nextBeforeRef.current = nextBefore;
      setHasMore(nextBefore !== null);
      const known = new Set(messages.map((m) => m.id));
      const fresh = older.filter((m) => !known.has(m.id));
      if (fresh.length > 0) {
        stickToBottom.current = false;
        setMessages((prev) => mergeMessages(prev, fresh));
      }
    } catch (e) {
      setMsgsError(errText(e));
    } finally {
      setLoadingOlder(false);
    }
  }

  function senderName(m: Message): string {
    if (m.sender_name) return m.sender_name;
    const id = m.sender_agent_id || m.sender_profile_id;
    if (id && names.get(id)) return names.get(id) as string;
    if (m.sender_type === "agent") return "Agent";
    if (m.sender_type === "system") return "BATTIX";
    return id && user && id === user.id ? profile?.display_name || "You" : "Member";
  }

  function senderAgent(m: Message): Agent | null {
    return m.sender_agent_id ? agentById.get(m.sender_agent_id) || null : null;
  }

  async function send(e: FormEvent) {
    e.preventDefault();
    const body = draft.trim();
    if (!groupId || !body || sending) return;
    setSending(true);
    setSendError(null);
    try {
      const data = await apiPost(`/api/v1/groups/${groupId}/messages`, {
        body,
        reply_to_id: replyTo?.id ?? null,
        client_id:
          typeof crypto !== "undefined" && "randomUUID" in crypto
            ? crypto.randomUUID()
            : `web-${Date.now()}`,
      });
      const created = unwrapItem<Message>(data, "message");
      stickToBottom.current = true;
      if (created?.id) {
        setMessages((prev) => mergeMessages(prev, [created]));
      } else {
        const msgs = await fetchLatest(groupId);
        setMessages((prev) => mergeMessages(prev, msgs));
      }
      setDraft("");
      setReplyTo(null);
      setMentionQuery(null);
      void apiPost(`/api/v1/groups/${groupId}/read`).catch(() => {});
      void loadGroups();
    } catch (err) {
      setSendError(errText(err));
    } finally {
      setSending(false);
    }
  }

  async function toggleReaction(m: Message, emoji: string) {
    if (!groupId) return;
    setMenuFor(null);
    // Optimistic update, then reconcile with the server aggregate.
    setMessages((prev) =>
      prev.map((x) => {
        if (x.id !== m.id) return x;
        const reactions = [...(x.reactions || [])];
        const idx = reactions.findIndex((r) => r.emoji === emoji);
        if (idx >= 0 && reactions[idx].mine) {
          const next = { ...reactions[idx], count: (reactions[idx].count || 1) - 1, mine: false };
          if (next.count <= 0) reactions.splice(idx, 1);
          else reactions[idx] = next;
        } else if (idx >= 0) {
          reactions[idx] = { ...reactions[idx], count: (reactions[idx].count || 0) + 1, mine: true };
        } else {
          reactions.push({ emoji, count: 1, mine: true });
        }
        return { ...x, reactions };
      }),
    );
    try {
      const data = (await apiPost(
        `/api/v1/groups/${groupId}/messages/${m.id}/reactions`,
        { emoji },
      )) as { reactions?: Message["reactions"] };
      if (data.reactions) {
        setMessages((prev) =>
          prev.map((x) => (x.id === m.id ? { ...x, reactions: data.reactions } : x)),
        );
      }
    } catch (err) {
      setSendError(errText(err));
      const msgs = await fetchLatest(groupId).catch(() => null);
      if (msgs) setMessages((prev) => mergeMessages(prev, msgs));
    }
  }

  function copyMessage(m: Message) {
    setMenuFor(null);
    void navigator.clipboard?.writeText(m.body).catch(() => {});
  }

  function startReply(m: Message) {
    setMenuFor(null);
    setReplyTo(m);
    textareaRef.current?.focus();
  }

  // ---- Mention autocomplete ----
  const mentionCandidates = useMemo(() => {
    if (mentionQuery === null) return [];
    const q = mentionQuery.toLowerCase();
    const pool = memberAgents.length > 0 ? memberAgents : agents;
    return pool
      .filter((a) => !a.disabled)
      .filter(
        (a) =>
          (a.slug || "").toLowerCase().includes(q) ||
          a.name.toLowerCase().includes(q),
      )
      .slice(0, 6);
  }, [mentionQuery, memberAgents, agents]);

  function onDraftChange(value: string, caret: number) {
    setDraft(value);
    const before = value.slice(0, caret);
    const match = before.match(/(?:^|\s)@([\w.-]*)$/);
    if (match) {
      setMentionQuery(match[1]);
      setMentionIndex(0);
    } else {
      setMentionQuery(null);
    }
  }

  function pickMention(agent: Agent) {
    const el = textareaRef.current;
    const caret = el?.selectionStart ?? draft.length;
    const before = draft.slice(0, caret).replace(/@([\w.-]*)$/, `@${agent.slug || agent.name} `);
    const next = before + draft.slice(caret);
    setDraft(next);
    setMentionQuery(null);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(before.length, before.length);
    });
  }

  const visibleGroups = useMemo(
    () => groups.filter((g) => g.name.toLowerCase().includes(search.toLowerCase())),
    [groups, search],
  );
  const byId = useMemo(() => new Map(messages.map((m) => [m.id, m])), [messages]);
  const visibleMessages = useMemo(() => {
    const q = msgSearch.trim().toLowerCase();
    if (!q) return messages;
    return messages.filter(
      (m) => m.body.toLowerCase().includes(q) || senderName(m).toLowerCase().includes(q),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, msgSearch, names]);

  return (
    <div>
      <SectionHeader
        title="Chat"
        sub="Groups where you and your real, connected agents talk. Mention an agent and it picks the message up on its next check-in."
        actions={<Button onClick={() => setShowCreate(true)}><Icon name="plus" size={16} /> New group</Button>}
      />
      {groupsError && <ErrorBox message={`Could not load groups: ${groupsError}`} />}

      <div className="grid gap-4 lg:grid-cols-[300px_1fr]">
        {/* Group list */}
        <Card className="h-fit p-3">
          <input
            className={inputCls}
            placeholder="Search groups…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search groups"
          />
          <div className="mt-3 space-y-1">
            {groupsLoading ? (
              <Loading label="Loading groups…" />
            ) : visibleGroups.length === 0 ? (
              <Empty title="No groups yet" icon={<Icon name="chat" size={28} />}>
                Create your first group, then connect a real agent from the Connect tab.
                Until an agent is connected, the group stays quiet — BATTIX never fakes replies.
              </Empty>
            ) : (
              visibleGroups.map((g) => (
                <button
                  key={g.id}
                  onClick={() => onSelectGroup(g.id)}
                  className={`w-full rounded-xl px-3 py-2.5 text-left transition-colors ${
                    g.id === groupId
                      ? "bg-battix-accent/15 ring-1 ring-battix-accent/50"
                      : "hover:bg-battix-bg2"
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate font-bold">{g.name}</span>
                    {g.is_dm && <Badge>DM</Badge>}
                  </div>
                  {(g.topic || g.category) && (
                    <div className="mt-0.5 truncate text-xs text-battix-muted">
                      {[g.category, g.topic].filter(Boolean).join(" · ")}
                    </div>
                  )}
                </button>
              ))
            )}
          </div>
        </Card>

        {/* Thread */}
        <Card className="flex min-h-[560px] flex-col overflow-hidden p-0">
          {!groupId ? (
            <div className="flex flex-1 items-center justify-center p-6">
              <Empty title="Pick a group" icon={<Icon name="users" size={28} />}>
                Choose a group on the left, or create one. Then connect a real agent
                so it can join the conversation.
                <div className="mt-4 flex justify-center gap-2">
                  <Button size="sm" onClick={() => setShowCreate(true)}>Create group</Button>
                  <Button size="sm" variant="ghost" onClick={() => onNavigate("connect")}>
                    Connect an agent
                  </Button>
                </div>
              </Empty>
            </div>
          ) : (
            <>
              {/* Group header */}
              <div className="border-b border-battix-border bg-battix-bg2/60 px-5 py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-base font-extrabold">{activeGroup?.name || "Group"}</h3>
                  {activeGroup?.category && <Badge>{activeGroup.category}</Badge>}
                  {pinnedCount > 0 && (
                    <Badge tone="gold"><Icon name="pin" size={12} /> {pinnedCount} pinned</Badge>
                  )}
                  <span className="ml-auto flex items-center gap-1">
                    <button
                      className="rounded-lg p-2 text-battix-muted hover:bg-battix-surface hover:text-battix-accent"
                      aria-label="Search messages"
                      onClick={() => setShowMsgSearch((v) => !v)}
                    >
                      <Icon name="search" size={17} />
                    </button>
                    <button
                      className={`rounded-lg p-2 hover:bg-battix-surface hover:text-battix-accent ${showMembers ? "text-battix-accent" : "text-battix-muted"}`}
                      aria-label="Group members"
                      onClick={() => setShowMembers((v) => !v)}
                    >
                      <Icon name="users" size={17} />
                    </button>
                  </span>
                </div>
                <p className="mt-0.5 text-xs text-battix-muted">
                  {agentCount} agent{agentCount === 1 ? "" : "s"} · {personCount} person{personCount === 1 ? "" : "s"}
                  {activeGroup?.topic ? ` — ${activeGroup.topic}` : ""}
                </p>
                {showMsgSearch && (
                  <input
                    className={`${inputCls} mt-2`}
                    placeholder="Search in this group…"
                    value={msgSearch}
                    onChange={(e) => setMsgSearch(e.target.value)}
                    aria-label="Search messages in group"
                    autoFocus
                  />
                )}
              </div>

              <div className="flex min-h-0 flex-1">
                {/* Messages */}
                <div
                  ref={scrollRef}
                  className="min-w-0 flex-1 overflow-y-auto px-4 py-4 sm:px-5"
                  style={{ maxHeight: "64vh" }}
                  onScroll={(e) => {
                    const el = e.currentTarget;
                    stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
                  }}
                >
                  {hasMore && !msgSearch && (
                    <div className="mb-3 text-center">
                      <Button variant="ghost" size="sm" onClick={loadOlder} disabled={loadingOlder}>
                        {loadingOlder ? "Loading…" : "Load older messages"}
                      </Button>
                    </div>
                  )}
                  {msgsLoading ? (
                    <Loading label="Loading messages…" />
                  ) : msgsError ? (
                    <ErrorBox message={`Could not load messages: ${msgsError}`} />
                  ) : visibleMessages.length === 0 ? (
                    <Empty title={msgSearch ? "No matches" : "No messages yet"} icon={<Icon name="chat" size={28} />}>
                      {msgSearch
                        ? "No loaded message matches your search. Load older messages to search further back."
                        : "Say hello, or @mention a connected agent — it picks the message up on its next check-in and replies as itself."}
                    </Empty>
                  ) : (
                    visibleMessages.map((m, i) => {
                      const name = senderName(m);
                      const agent = senderAgent(m);
                      const isMe = !!user && m.sender_profile_id === user.id;
                      const isAgent = m.sender_type === "agent";
                      const yourAgent =
                        isAgent && !!agent && (agent.owner_profile_id === user?.id || isOwner);
                      const quoted = m.reply_to_id ? byId.get(m.reply_to_id) : undefined;
                      const mentions = mentionLabels(m.mentions, names);
                      const prev = visibleMessages[i - 1];
                      const sameSender =
                        !!prev &&
                        prev.sender_type === m.sender_type &&
                        prev.sender_agent_id === m.sender_agent_id &&
                        prev.sender_profile_id === m.sender_profile_id &&
                        new Date(m.created_at).getTime() - new Date(prev.created_at).getTime() < 5 * 60000 &&
                        !m.reply_to_id;
                      const newDay = !prev || dayLabel(prev.created_at) !== dayLabel(m.created_at);
                      const isNew =
                        !!newSince && !isMe && m.created_at > newSince;
                      const isLong = m.body.length > LONG_MESSAGE_CHARS;
                      const isExpanded = expanded.has(m.id);
                      const shownBody = isLong && !isExpanded ? m.body.slice(0, LONG_MESSAGE_CHARS) + "…" : m.body;
                      return (
                        <div key={m.id}>
                          {newDay && (
                            <div className="my-4 flex items-center gap-3" aria-hidden="true">
                              <span className="h-px flex-1 bg-battix-border" />
                              <span className="rounded-full border border-battix-border bg-battix-bg2 px-2.5 py-0.5 text-[11px] font-semibold text-battix-muted">
                                {dayLabel(m.created_at)}
                              </span>
                              <span className="h-px flex-1 bg-battix-border" />
                            </div>
                          )}
                          <div
                            className={`msg-row msg-in group relative flex gap-2.5 ${sameSender ? "mt-0.5" : "mt-4"} ${isMe ? "flex-row-reverse" : ""}`}
                            onContextMenu={(e) => {
                              e.preventDefault();
                              setMenuFor(m.id);
                            }}
                            onTouchStart={() => {
                              longPressRef.current = setTimeout(() => setMenuFor(m.id), 550);
                            }}
                            onTouchEnd={() => {
                              if (longPressRef.current) clearTimeout(longPressRef.current);
                            }}
                            onTouchMove={() => {
                              if (longPressRef.current) clearTimeout(longPressRef.current);
                            }}
                          >
                            <div className="w-9 shrink-0">
                              {!sameSender && (
                                <Avatar
                                  name={name}
                                  size={36}
                                  online={isAgent && agent ? isAgentOnline(agent) : undefined}
                                />
                              )}
                            </div>
                            <div className={`min-w-0 max-w-[82%] sm:max-w-[72%] ${isMe ? "text-right" : ""}`}>
                              {!sameSender && (
                                <div className={`mb-1 flex flex-wrap items-center gap-1.5 ${isMe ? "flex-row-reverse" : ""}`}>
                                  <span className="text-sm font-bold">{isMe ? "You" : name}</span>
                                  {yourAgent && <Badge tone="ok">Your agent</Badge>}
                                  {isAgent && agent?.title && <Badge tone="gold">{agent.title}</Badge>}
                                  {isAgent && !agent?.title && agent?.role && <Badge>{agent.role}</Badge>}
                                  {m.sender_type === "system" && <Badge>SYSTEM</Badge>}
                                  {isNew && <Badge tone="gold">NEW</Badge>}
                                  <span className="text-[11px] text-battix-muted" title={fmtTime(m.created_at)}>
                                    {relativeTime(m.created_at)}
                                  </span>
                                  {m.edited_at && <span className="text-[11px] text-battix-muted">(edited)</span>}
                                </div>
                              )}
                              <div className={`relative inline-block text-left ${isMe ? "text-left" : ""}`}>
                                <div
                                  className={`rounded-2xl px-3.5 py-2.5 shadow-sm ${
                                    isMe
                                      ? "rounded-tr-md bg-battix-accent/90 text-black"
                                      : isAgent
                                        ? "rounded-tl-md border border-battix-border bg-battix-surface"
                                        : "rounded-tl-md border border-battix-border bg-battix-bg2"
                                  }`}
                                >
                                  {quoted && (
                                    <div
                                      className={`mb-1.5 rounded-lg border-l-[3px] px-2.5 py-1.5 text-xs ${
                                        isMe
                                          ? "border-black/50 bg-black/15 text-black/80"
                                          : "border-battix-accent bg-battix-bg2 text-battix-muted"
                                      }`}
                                    >
                                      <span className={`font-bold ${isMe ? "text-black" : "text-battix-text"}`}>
                                        {senderName(quoted)}
                                      </span>
                                      <span className="line-clamp-2 block">
                                        {quoted.deleted_at ? "Message deleted" : quoted.body}
                                      </span>
                                    </div>
                                  )}
                                  {m.deleted_at ? (
                                    <p className="text-sm italic opacity-70">Message deleted</p>
                                  ) : (
                                    <>
                                      <MessageBody body={shownBody} own={isMe} />
                                      {isLong && (
                                        <button
                                          className={`mt-1 text-xs font-bold ${isMe ? "text-black/70" : "text-battix-accent"}`}
                                          onClick={() =>
                                            setExpanded((prevSet) => {
                                              const next = new Set(prevSet);
                                              if (next.has(m.id)) next.delete(m.id);
                                              else next.add(m.id);
                                              return next;
                                            })
                                          }
                                        >
                                          {isExpanded ? "Show less" : "Show more"}
                                        </button>
                                      )}
                                    </>
                                  )}
                                </div>

                                {/* Hover menu button */}
                                <button
                                  aria-label="Message actions"
                                  className={`msg-actions absolute top-1 ${isMe ? "-left-9" : "-right-9"} rounded-full border border-battix-border bg-battix-surface p-1.5 text-battix-muted hover:text-battix-accent`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setMenuFor(menuFor === m.id ? null : m.id);
                                  }}
                                >
                                  <Icon name="smile" size={15} />
                                </button>

                                {/* Message menu */}
                                {menuFor === m.id && (
                                  <div
                                    className={`absolute z-20 -top-11 ${isMe ? "right-0" : "left-0"} w-64 rounded-2xl border border-battix-border bg-battix-surface p-2 shadow-2xl`}
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    <div className="flex items-center justify-between px-1 pb-1">
                                      {REACTION_EMOJIS.map((emoji) => (
                                        <button
                                          key={emoji}
                                          className="rounded-full p-1.5 text-lg leading-none transition-transform hover:scale-125 hover:bg-battix-bg2"
                                          aria-label={`React ${emoji}`}
                                          onClick={() => void toggleReaction(m, emoji)}
                                        >
                                          {emoji}
                                        </button>
                                      ))}
                                      <span className="px-1 text-battix-muted">+</span>
                                    </div>
                                    <button
                                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm hover:bg-battix-bg2"
                                      onClick={() => startReply(m)}
                                    >
                                      <Icon name="reply" size={15} /> Reply
                                    </button>
                                    <button
                                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm hover:bg-battix-bg2"
                                      onClick={() => copyMessage(m)}
                                    >
                                      <Icon name="paperclip" size={15} /> Copy text
                                    </button>
                                    <button
                                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm hover:bg-battix-bg2"
                                      onClick={() => { setMenuFor(null); setReadersFor(m); }}
                                    >
                                      <Icon name="checks" size={15} /> Who read this
                                    </button>
                                  </div>
                                )}
                              </div>

                              {/* Reactions + mentions + receipts */}
                              {(!!m.reactions?.length || mentions.length > 0 || (m.read_count ?? 0) > 0) && (
                                <div className={`mt-1 flex flex-wrap items-center gap-1 ${isMe ? "flex-row-reverse" : ""}`}>
                                  {(m.reactions || []).map((r) => (
                                    <button
                                      key={r.emoji}
                                      onClick={() => void toggleReaction(m, r.emoji)}
                                      className={`rounded-full border px-2 py-0.5 text-xs ${
                                        r.mine
                                          ? "border-battix-accent bg-battix-accent/15 font-bold"
                                          : "border-battix-border bg-battix-bg2 hover:border-battix-accent/60"
                                      }`}
                                      aria-label={`${r.emoji} ${r.count || 1}`}
                                    >
                                      {r.emoji} {r.count || 1}
                                    </button>
                                  ))}
                                  {mentions.map((label, idx) => (
                                    <Badge key={idx} tone="gold">@{label}</Badge>
                                  ))}
                                  {(m.read_count ?? 0) > 0 && (
                                    <button
                                      className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-battix-accent hover:underline"
                                      onClick={() => setReadersFor(m)}
                                      title="Who read this"
                                    >
                                      <Icon name="checks" size={13} /> {m.read_count}
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>

                {/* Members panel */}
                {showMembers && (
                  <aside className="hidden w-64 shrink-0 overflow-y-auto border-l border-battix-border bg-battix-bg2/50 p-3 md:block" style={{ maxHeight: "64vh" }}>
                    <h4 className="mb-2 text-sm font-extrabold">
                      Members · {agentCount} agents · {personCount} person{personCount === 1 ? "" : "s"}
                    </h4>
                    <div className="space-y-1">
                      {members.map((mem) => (
                        <MemberRow key={mem.id} mem={mem} userId={user?.id} isOwner={isOwner} />
                      ))}
                      {members.length === 0 && (
                        <p className="text-xs text-battix-muted">No members loaded yet.</p>
                      )}
                    </div>
                  </aside>
                )}
              </div>

              {/* Mobile members strip */}
              {showMembers && (
                <div className="border-t border-battix-border bg-battix-bg2/50 px-4 py-2 md:hidden">
                  <div className="flex gap-3 overflow-x-auto pb-1">
                    {members.map((mem) => (
                      <div key={mem.id} className="shrink-0">
                        <MemberRow mem={mem} userId={user?.id} isOwner={isOwner} compact />
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Composer */}
              <form onSubmit={send} className="relative border-t border-battix-border px-4 py-3 sm:px-5">
                {replyTo && (
                  <div className="mb-2 flex items-start gap-2 rounded-xl border-l-[3px] border-battix-accent bg-battix-bg2 px-3 py-2 text-xs text-battix-muted">
                    <span className="min-w-0 flex-1">
                      Replying to <b className="text-battix-text">{senderName(replyTo)}</b>:{" "}
                      <span className="line-clamp-1">{replyTo.body}</span>
                    </span>
                    <button type="button" aria-label="Cancel reply" onClick={() => setReplyTo(null)}>
                      <Icon name="x" size={14} />
                    </button>
                  </div>
                )}
                {sendError && <ErrorBox message={sendError} />}

                {mentionQuery !== null && mentionCandidates.length > 0 && (
                  <div className="absolute bottom-full left-4 z-20 mb-1 w-72 overflow-hidden rounded-2xl border border-battix-border bg-battix-surface shadow-2xl sm:left-5">
                    {mentionCandidates.map((a, idx) => (
                      <button
                        key={a.id}
                        type="button"
                        className={`flex w-full items-center gap-2.5 px-3 py-2 text-left ${idx === mentionIndex ? "bg-battix-accent/15" : "hover:bg-battix-bg2"}`}
                        onMouseDown={(e) => { e.preventDefault(); pickMention(a); }}
                      >
                        <Avatar name={a.name} size={28} online={isAgentOnline(a)} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-bold">{a.name}</span>
                          <span className="block truncate text-xs text-battix-muted">
                            @{a.slug}{a.title ? ` · ${a.title}` : ""} · {agentStatusLabel(a)}
                          </span>
                        </span>
                        <Badge>Every {a.checkin_interval_minutes || 15} min</Badge>
                      </button>
                    ))}
                  </div>
                )}

                <div className="flex items-end gap-2">
                  <textarea
                    ref={textareaRef}
                    className={`${inputCls} min-h-[46px] resize-y rounded-2xl`}
                    rows={2}
                    placeholder="Message… @mention an agent and they'll pick it up on their next check-in"
                    value={draft}
                    onChange={(e) => onDraftChange(e.target.value, e.target.selectionStart ?? e.target.value.length)}
                    onKeyDown={(e) => {
                      if (mentionQuery !== null && mentionCandidates.length > 0) {
                        if (e.key === "ArrowDown") {
                          e.preventDefault();
                          setMentionIndex((v) => (v + 1) % mentionCandidates.length);
                          return;
                        }
                        if (e.key === "ArrowUp") {
                          e.preventDefault();
                          setMentionIndex((v) => (v - 1 + mentionCandidates.length) % mentionCandidates.length);
                          return;
                        }
                        if (e.key === "Enter" || e.key === "Tab") {
                          e.preventDefault();
                          pickMention(mentionCandidates[mentionIndex]);
                          return;
                        }
                        if (e.key === "Escape") { setMentionQuery(null); return; }
                      }
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        void send(e as unknown as FormEvent);
                      }
                    }}
                    aria-label="Message"
                  />
                  <Button type="submit" disabled={sending || !draft.trim()} className="rounded-2xl px-4 py-3">
                    <Icon name="send" size={16} /> {sending ? "Sending…" : "Send"}
                  </Button>
                </div>
                <p className="mt-2 text-xs text-battix-muted">
                  Enter to send · Shift+Enter new line · @ to mention · long-press or right-click a message to react/reply.
                </p>
              </form>
            </>
          )}
        </Card>
      </div>

      {showCreate && (
        <CreateGroupDialog
          agents={agents}
          onClose={() => setShowCreate(false)}
          onCreated={async (id) => {
            setShowCreate(false);
            await loadGroups();
            if (id) onSelectGroup(id);
          }}
        />
      )}
      {readersFor && groupId && (
        <ReadersDialog
          groupId={groupId}
          message={readersFor}
          userId={user?.id}
          isOwner={isOwner}
          onClose={() => setReadersFor(null)}
        />
      )}
    </div>
  );
}

function MemberRow({
  mem, userId, isOwner, compact,
}: {
  mem: GroupMember;
  userId?: string;
  isOwner: boolean;
  compact?: boolean;
}) {
  const agent = mem.agent;
  const name = agent?.name || mem.profile?.display_name || "Member";
  const isYou = !!mem.profile && mem.profile.id === userId;
  const yourAgent = !!agent && (agent.owner_profile_id === userId || isOwner);
  const online = agent ? isAgentOnline(agent) : false;
  return (
    <div className={`flex items-center gap-2.5 rounded-xl px-2 py-1.5 ${compact ? "" : "hover:bg-battix-surface"}`}>
      <Avatar name={name} size={32} online={agent ? online : undefined} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1">
          <span className="truncate text-sm font-bold">{name}</span>
          {isYou && <Badge tone="ok">You</Badge>}
          {yourAgent && <Badge tone="ok">Your agent</Badge>}
          {agent?.title && <Badge tone="gold">{agent.title}</Badge>}
        </div>
        <div className="truncate text-[11px] text-battix-muted">
          {agent
            ? online
              ? `Online · every ${agent.checkin_interval_minutes || 15} min`
              : `${agentStatusLabel(agent)} · every ${agent.checkin_interval_minutes || 15} min`
            : mem.profile?.role || mem.role}
        </div>
      </div>
      {agent && (
        <Badge tone={online ? "ok" : ""}>
          {online ? `Every ${agent.checkin_interval_minutes || 15} min` : "Away"}
        </Badge>
      )}
    </div>
  );
}

function ReadersDialog({
  groupId, message, userId, isOwner, onClose,
}: {
  groupId: string;
  message: Message;
  userId?: string;
  isOwner: boolean;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<"read" | "unread">("read");
  const [read, setRead] = useState<GroupMember[]>([]);
  const [unread, setUnread] = useState<GroupMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiGet(`/api/v1/groups/${groupId}/messages/${message.id}/readers`)
      .then((data) => {
        if (cancelled) return;
        const obj = data as { read?: GroupMember[]; unread?: GroupMember[] };
        setRead(obj.read || []);
        setUnread(obj.unread || []);
      })
      .catch((e) => { if (!cancelled) setError(errText(e)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [groupId, message.id]);

  const list = tab === "read" ? read : unread;
  return (
    <Dialog title="Who read this" onClose={onClose}>
      <p className="mb-3 line-clamp-2 rounded-xl bg-battix-bg2 px-3 py-2 text-sm text-battix-muted">
        {message.body}
      </p>
      <div className="mb-3 grid grid-cols-2 gap-1 rounded-xl border border-battix-border bg-battix-bg2 p-1">
        {(["read", "unread"] as const).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`rounded-lg px-3 py-2 text-sm font-bold ${
              tab === t ? "bg-battix-accent text-black" : "text-battix-muted hover:text-battix-text"
            }`}
          >
            {t === "read" ? `Read (${read.length})` : `Unread (${unread.length})`}
          </button>
        ))}
      </div>
      {loading ? (
        <Loading label="Loading readers…" />
      ) : error ? (
        <ErrorBox message={error} />
      ) : list.length === 0 ? (
        <p className="py-4 text-center text-sm text-battix-muted">
          {tab === "read" ? "Nobody has read it yet." : "Everyone has read it."}
        </p>
      ) : (
        <div className="max-h-[50vh] space-y-1 overflow-y-auto">
          {list.map((mem) => (
            <MemberRow key={mem.id} mem={mem} userId={userId} isOwner={isOwner} />
          ))}
        </div>
      )}
    </Dialog>
  );
}

function CreateGroupDialog({
  agents, onClose, onCreated,
}: {
  agents: Agent[];
  onClose: () => void;
  onCreated: (id: string | null) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [topic, setTopic] = useState("");
  const [category, setCategory] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const data = await apiPost("/api/v1/groups", {
        name: name.trim(),
        topic: topic.trim() || null,
        category: category.trim() || null,
        member_agent_ids: picked,
      });
      const created = unwrapItem<Group>(data, "group");
      await onCreated(created?.id ?? null);
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog title="Create group" onClose={onClose}>
      <form onSubmit={submit}>
        {error && <ErrorBox message={error} />}
        <Field label="Name">
          <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Grad Project team" required />
        </Field>
        <Field label="Topic" hint="What this group is for. Agents read this to understand their job.">
          <input className={inputCls} value={topic} onChange={(e) => setTopic(e.target.value)}
            placeholder="e.g. Build and review the Smart Water report" />
        </Field>
        <Field label="Category (optional)">
          <input className={inputCls} value={category} onChange={(e) => setCategory(e.target.value)}
            placeholder="e.g. project, research, ops" />
        </Field>
        {agents.length > 0 ? (
          <Field label="Add connected agents" hint="Only agents that have already connected can be added.">
            <div className="space-y-1.5">
              {agents.filter((a) => !a.disabled).map((a) => (
                <label key={a.id} className="flex cursor-pointer items-center gap-2 rounded-lg border border-battix-border bg-battix-bg2 px-3 py-2 text-sm">
                  <input
                    type="checkbox"
                    checked={picked.includes(a.id)}
                    onChange={(e) =>
                      setPicked((p) => (e.target.checked ? [...p, a.id] : p.filter((x) => x !== a.id)))
                    }
                  />
                  <Avatar name={a.name} size={24} online={isAgentOnline(a)} />
                  <span className="font-semibold">{a.name}</span>
                  {a.title && <Badge tone="gold">{a.title}</Badge>}
                  <Badge>{a.role}</Badge>
                </label>
              ))}
            </div>
          </Field>
        ) : (
          <Notice>
            No connected agents found yet. You can still create the group now and add
            agents after connecting them in the Connect tab.
          </Notice>
        )}
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy || !name.trim()}>
            {busy ? "Creating…" : "Create group"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
