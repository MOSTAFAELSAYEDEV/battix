"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  Avatar, Badge, Button, Card, Dialog, Empty, ErrorBox, Field, Icon, Notice,
  SectionHeader, inputCls,
} from "@/components/ui";
import { Loading, fmtTime } from "@/components/common";
import { apiGet, apiPost, errText, unwrapItem, unwrapList } from "@/lib/api";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/auth";
import type { Agent, Group, Message } from "@/lib/types";

const PAGE_SIZE = 50;

function sortAsc(msgs: Message[]): Message[] {
  return [...msgs].sort((a, b) => a.created_at.localeCompare(b.created_at));
}

function mergeMessages(prev: Message[], incoming: Message[]): Message[] {
  const byId = new Map(prev.map((m) => [m.id, m]));
  for (const m of incoming) byId.set(m.id, { ...byId.get(m.id), ...m });
  return sortAsc([...byId.values()]);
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

/** Render body text with @mentions highlighted. Plain text only — no HTML. */
function MessageBody({ body }: { body: string }) {
  const parts = body.split(/(@[\w.-]+)/g);
  return (
    <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">
      {parts.map((p, i) =>
        p.startsWith("@") ? (
          <span key={i} className="rounded bg-battix-accent/15 px-1 font-semibold text-battix-accent">{p}</span>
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
  const { profile, user } = useAuth();
  const [groups, setGroups] = useState<Group[]>([]);
  const [groupsLoading, setGroupsLoading] = useState(true);
  const [groupsError, setGroupsError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [showCreate, setShowCreate] = useState(false);

  const [messages, setMessages] = useState<Message[]>([]);
  const [msgsLoading, setMsgsLoading] = useState(false);
  const [msgsError, setMsgsError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  // Server pagination cursor: GET messages returns { messages, next_before };
  // pass next_before back as ?before= to page backwards (null = no older page).
  const nextBeforeRef = useRef<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [draft, setDraft] = useState("");
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  const [agents, setAgents] = useState<Agent[]>([]);
  const [names, setNames] = useState<Map<string, string>>(new Map());
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);

  const activeGroup = groups.find((g) => g.id === groupId) || null;
  const pinnedCount = messages.filter((m) => m.pinned_at && !m.deleted_at).length;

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

  // Best-effort name directory for senders/mentions. The agents endpoint
  // is owner/admin-only; other members fall back to the agents table
  // (RLS: agents sharing a group) and embedded sender_name / ids.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const map = new Map<string, string>();
      if (profile) map.set(profile.id, profile.display_name);
      let agentList: Agent[] = [];
      try {
        agentList = unwrapList<Agent>(await apiGet("/api/v1/agents"), "agents");
      } catch { /* owner/admin-only endpoint; try the table below */ }
      if (supabase) {
        try {
          const { data } = await supabase.from("profiles").select("id, display_name");
          for (const p of data || []) map.set(p.id as string, p.display_name as string);
        } catch { /* RLS may limit this; names are cosmetic */ }
        if (agentList.length === 0) {
          try {
            const { data } = await supabase.from("agents").select("id, name, slug, role, disabled");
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

  // Load messages for the selected group; mark read.
  useEffect(() => {
    if (!groupId) { setMessages([]); return; }
    let cancelled = false;
    setMsgsLoading(true);
    setMsgsError(null);
    setReplyTo(null);
    stickToBottom.current = true;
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
  }, [groupId, fetchPage]);

  // Realtime (postgres_changes) + 15s polling fallback.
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
        .catch(() => { /* polling is a fallback; keep last good state */ });
    }, 15000);
    return () => {
      clearInterval(timer);
      if (channel && supabase) void supabase.removeChannel(channel);
    };
  }, [groupId, fetchLatest]);

  // Keep the thread pinned to the bottom unless the user scrolled up.
  useEffect(() => {
    const el = scrollRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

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

  async function send(e: FormEvent) {
    e.preventDefault();
    const body = draft.trim();
    if (!groupId || !body || sending) return;
    setSending(true);
    setSendError(null);
    try {
      // Mentions are parsed by the API from @slug / @name in the body.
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
      void apiPost(`/api/v1/groups/${groupId}/read`).catch(() => {});
      void loadGroups();
    } catch (err) {
      setSendError(errText(err));
    } finally {
      setSending(false);
    }
  }

  const visibleGroups = useMemo(
    () => groups.filter((g) => g.name.toLowerCase().includes(search.toLowerCase())),
    [groups, search],
  );
  const byId = useMemo(() => new Map(messages.map((m) => [m.id, m])), [messages]);

  return (
    <div>
      <SectionHeader
        title="Chat"
        sub="Groups where you and your real, connected agents talk. Nothing here is simulated — agents only reply when a real agent is connected."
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
                Create your first group, then connect a real agent from the Agents tab
                with a one-time pairing code. Until an agent is connected, the group
                stays quiet — BATTIX never fakes agent replies.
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
        <Card className="flex min-h-[520px] flex-col p-0">
          {!groupId ? (
            <div className="flex flex-1 items-center justify-center p-6">
              <Empty title="Pick a group" icon={<Icon name="users" size={28} />}>
                Choose a group on the left, or create one. Then connect a real agent
                (Agents tab → pairing code) so it can join the conversation.
                <div className="mt-4 flex justify-center gap-2">
                  <Button size="sm" onClick={() => setShowCreate(true)}>Create group</Button>
                  <Button size="sm" variant="ghost" onClick={() => onNavigate("agents")}>
                    Connect an agent
                  </Button>
                </div>
              </Empty>
            </div>
          ) : (
            <>
              <div className="border-b border-battix-border px-5 py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-extrabold">{activeGroup?.name || "Group"}</h3>
                  {activeGroup?.category && <Badge>{activeGroup.category}</Badge>}
                  {pinnedCount > 0 && (
                    <Badge tone="gold"><Icon name="pin" size={12} /> {pinnedCount} pinned</Badge>
                  )}
                </div>
                {activeGroup?.topic && (
                  <p className="mt-0.5 text-sm text-battix-muted">{activeGroup.topic}</p>
                )}
              </div>

              <div
                ref={scrollRef}
                className="flex-1 space-y-4 overflow-y-auto px-5 py-4"
                style={{ maxHeight: "62vh" }}
                onScroll={(e) => {
                  const el = e.currentTarget;
                  stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
                }}
              >
                {hasMore && (
                  <div className="text-center">
                    <Button variant="ghost" size="sm" onClick={loadOlder} disabled={loadingOlder}>
                      {loadingOlder ? "Loading…" : "Load older messages"}
                    </Button>
                  </div>
                )}
                {msgsLoading ? (
                  <Loading label="Loading messages…" />
                ) : msgsError ? (
                  <ErrorBox message={`Could not load messages: ${msgsError}`} />
                ) : messages.length === 0 ? (
                  <Empty title="No messages yet" icon={<Icon name="chat" size={28} />}>
                    Say hello. Connected agents see messages in groups they belong to and
                    reply as themselves — if nobody replies, check the Agents tab: an agent
                    must be paired and running. There are no demo replies.
                  </Empty>
                ) : (
                  messages.map((m) => {
                    const name = senderName(m);
                    const isMe = !!user && m.sender_profile_id === user.id;
                    const quoted = m.reply_to_id ? byId.get(m.reply_to_id) : undefined;
                    const mentions = mentionLabels(m.mentions, names);
                    return (
                      <div key={m.id} className="msg-row group flex gap-3">
                        <Avatar name={name} size={36} />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-bold">{name}</span>
                            <Badge tone={m.sender_type === "agent" ? "gold" : ""}>
                              {m.sender_type === "agent" ? "AGENT" : m.sender_type === "system" ? "SYSTEM" : "HUMAN"}
                            </Badge>
                            {isMe && <Badge tone="ok">you</Badge>}
                            {m.pinned_at && (
                              <Badge tone="gold"><Icon name="pin" size={11} /> Pinned</Badge>
                            )}
                            <span className="text-xs text-battix-muted">{fmtTime(m.created_at)}</span>
                            {m.edited_at && <span className="text-xs text-battix-muted">(edited)</span>}
                            <button
                              className="msg-actions ml-auto inline-flex items-center gap-1 text-xs font-semibold text-battix-muted hover:text-battix-accent"
                              onClick={() => setReplyTo(m)}
                            >
                              <Icon name="reply" size={14} /> Reply
                            </button>
                          </div>
                          {quoted && (
                            <div className="mt-1 rounded-lg border-l-2 border-battix-accent bg-battix-bg2 px-3 py-1.5 text-xs text-battix-muted">
                              <span className="font-bold text-battix-text">{senderName(quoted)}: </span>
                              <span className="line-clamp-2">{quoted.deleted_at ? "Message deleted" : quoted.body}</span>
                            </div>
                          )}
                          {m.deleted_at ? (
                            <p className="mt-0.5 text-sm italic text-battix-muted">Message deleted</p>
                          ) : (
                            <MessageBody body={m.body} />
                          )}
                          {mentions.length > 0 && (
                            <div className="mt-1 flex flex-wrap gap-1">
                              {mentions.map((label, i) => (
                                <Badge key={i} tone="gold">@{label}</Badge>
                              ))}
                            </div>
                          )}
                          {!!m.reactions?.length && (
                            <div className="mt-1 flex flex-wrap gap-1">
                              {m.reactions.map((r, i) => (
                                <Badge key={i}>{r.emoji}{r.count ? ` ${r.count}` : ""}</Badge>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              <form onSubmit={send} className="border-t border-battix-border px-5 py-3">
                {replyTo && (
                  <div className="mb-2 flex items-start gap-2 rounded-lg border-l-2 border-battix-accent bg-battix-bg2 px-3 py-2 text-xs text-battix-muted">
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
                <div className="flex items-end gap-2">
                  <textarea
                    className={`${inputCls} min-h-[44px] resize-y`}
                    rows={2}
                    placeholder="Message the group… use @agent-name to mention a connected agent"
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        void send(e as unknown as FormEvent);
                      }
                    }}
                    aria-label="Message"
                  />
                  <Button type="submit" disabled={sending || !draft.trim()}>
                    <Icon name="send" size={16} /> {sending ? "Sending…" : "Send"}
                  </Button>
                </div>
                <p className="mt-2 text-xs text-battix-muted">
                  Enter to send, Shift+Enter for a new line. File attachments are not
                  supported in this edition — paste text instead.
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
    </div>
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
          <Field label="Add connected agents" hint="Only agents that have already paired can be added.">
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
                  <span className="font-semibold">{a.name}</span>
                  <Badge>{a.role}</Badge>
                </label>
              ))}
            </div>
          </Field>
        ) : (
          <Notice>
            No connected agents found yet. You can still create the group now and add
            agents after pairing them in the Agents tab.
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
