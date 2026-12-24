"use client";

import {
  useCallback, useEffect, useMemo, useRef, useState, type FormEvent,
} from "react";
import {
  Avatar, Badge, Button, Dialog, Empty, ErrorBox, Field, Icon, Notice, inputCls,
} from "@/components/ui";
import { Loading, agentStatusLabel, fmtTime, isAgentOnline } from "@/components/common";
import {
  apiDelete, apiGet, apiPost, errText, fmtBytes, isImage, normalizeMessage, num,
  resolveAttachmentUrl, unwrapItem, unwrapList, uploadAttachment,
} from "@/lib/api";
import { supabase } from "@/lib/supabase";
import { prettifyDisplayName, useAuth } from "@/lib/auth";
import type { Agent, Attachment, Group, GroupMember, Message } from "@/lib/types";

// Chat v2: Slack/Linear-style rows (avatar column + name header + w-fit
// bubble) so own/other alignment, grouping, and bubble widths stay
// consistent; dir="auto" per message for correct RTL Arabic; time and
// read ticks live inside the bubble so grouped messages never lose them;
// hover toolbar floats above the row instead of covering the text.
// Attachments: paperclip / drag-drop / paste, preview before send,
// per-file upload progress, image thumbnails + file cards with download.
// The group list lives in the app sidebar on desktop; on mobile this
// view shows the list first, then the thread full-screen.

const PAGE_SIZE = 50;
const REACTION_EMOJIS = ["👍", "✅", "😂", "🎉", "🙏", "❤️"];
const LONG_MESSAGE_CHARS = 700;

interface PendingFile {
  id: string;
  file: File;
  previewUrl: string | null;
  progress: number;
  status: "ready" | "uploading" | "error";
  error?: string;
}

function sortAsc(msgs: Message[]): Message[] {
  return [...msgs].sort((a, b) => a.created_at.localeCompare(b.created_at));
}

function mergeMessages(prev: Message[], incoming: Message[]): Message[] {
  const byId = new Map(prev.map((m) => [m.id, m]));
  for (const raw of incoming) {
    const m = normalizeMessage(raw);
    const existing = byId.get(m.id);
    // Realtime rows may lack embedded attachments/reactions; keep ours.
    byId.set(m.id, {
      ...existing, ...m,
      attachments: m.attachments?.length ? m.attachments : existing?.attachments,
      reactions: m.reactions?.length ? m.reactions : existing?.reactions,
      read_count: m.read_count ?? existing?.read_count,
      sender_name: m.sender_name ?? existing?.sender_name,
    });
  }
  return sortAsc([...byId.values()]);
}

function clockTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}
/** HH:MM:SS — so reply latency can be measured at a glance. */
function clockTimeSec(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString(undefined, {
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  });
}
function fullDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString(undefined, {
    weekday: "short", year: "numeric", month: "short", day: "numeric",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  });
}
function latencyLabel(fromIso: string, toIso: string): string {
  const sec = Math.round((new Date(toIso).getTime() - new Date(fromIso).getTime()) / 1000);
  if (!Number.isFinite(sec) || sec < 0) return "";
  if (sec < 60) return `replied after ${sec}s`;
  if (sec < 3600) return `replied after ${Math.floor(sec / 60)}m ${sec % 60}s`;
  return `replied after ${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m`;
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
  return [...new Set(out)];
}

/** Body text with @mention chips and safe linkification. dir=auto for RTL. */
function MessageBody({ body }: { body: string }) {
  const parts = body.split(/(@[\w.-]+|https?:\/\/[^\s<]+)/g);
  return (
    <p dir="auto" className="whitespace-pre-wrap break-words text-[15px] leading-relaxed [overflow-wrap:anywhere] [unicode-bidi:plaintext]">
      {parts.map((p, i) => {
        if (p.startsWith("@")) {
          return (
            <span key={i} className="rounded px-1 py-px font-semibold text-battix-accent bg-battix-accent/10">
              {p}
            </span>
          );
        }
        if (/^https?:\/\//.test(p)) {
          return (
            <a key={i} href={p} target="_blank" rel="noopener noreferrer" className="break-all underline decoration-battix-accent/40 underline-offset-2 hover:decoration-battix-accent">
              {p}
            </a>
          );
        }
        return <span key={i}>{p}</span>;
      })}
    </p>
  );
}

// ---------- Attachment rendering ----------
function AttachmentView({
  att, groupId, onPreview,
}: {
  att: Attachment;
  groupId: string;
  onPreview: (att: Attachment, url: string) => void;
}) {
  const [url, setUrl] = useState<string | null>(att.signed_url || att.url || null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const image = isImage(att);

  useEffect(() => {
    let cancelled = false;
    if (!url && image) {
      void resolveAttachmentUrl(groupId, att).then((u) => {
        if (!cancelled) { if (u) setUrl(u); else setFailed(true); }
      });
    }
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [att.path, groupId]);

  async function download() {
    setBusy(true);
    try {
      const u = url || (await resolveAttachmentUrl(groupId, att));
      if (!u) { setFailed(true); return; }
      setUrl(u);
      const a = document.createElement("a");
      a.href = u; a.download = att.name; a.target = "_blank"; a.rel = "noopener";
      a.click();
    } finally {
      setBusy(false);
    }
  }

  if (image) {
    return (
      <button
        type="button"
        className="block overflow-hidden rounded-xl border border-battix-border bg-battix-bg2"
        onClick={() => (url ? onPreview(att, url) : void download())}
        aria-label={`Open image ${att.name}`}
      >
        {url && !failed ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={url} alt={att.name} loading="lazy"
            className="max-h-72 w-auto max-w-full object-cover"
            onError={() => setFailed(true)}
          />
        ) : (
          <span className="flex h-28 w-52 items-center justify-center gap-2 text-sm text-battix-muted">
            <Icon name="image" size={20} /> {failed ? "Image unavailable" : "Loading image…"}
          </span>
        )}
      </button>
    );
  }
  return (
    <div className="flex max-w-[380px] items-center gap-3 rounded-xl border border-battix-border bg-battix-bg2/70 px-3 py-2.5">
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-battix-surface2 text-battix-muted">
        <Icon name="file" size={19} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium" dir="auto" title={att.name}>{att.name}</span>
        <span className="block text-xs text-battix-faint">
          {[fmtBytes(att.size), att.mime].filter(Boolean).join(" · ") || "File"}
          {failed && <span className="text-battix-bad"> · download unavailable</span>}
        </span>
      </span>
      <button
        type="button" onClick={() => void download()} disabled={busy}
        aria-label={`Download ${att.name}`} title="Download"
        className="shrink-0 rounded-lg p-2 text-battix-muted transition-colors hover:bg-battix-surface2 hover:text-battix-text disabled:opacity-50"
      >
        <Icon name="download" size={17} />
      </button>
    </div>
  );
}

export default function ChatView({
  groupId, onSelectGroup, onNavigate, embedded = false, onActivity,
}: {
  groupId: string | null;
  onSelectGroup: (id: string | null) => void;
  onNavigate: (view: string) => void;
  /** Meeting-room hologram: full chat (who-read, uploads, reply,
   *  reactions, mentions) for the current group, no group list. */
  embedded?: boolean;
  onActivity?: (mentionedAgentIds: string[]) => void;
}) {
  const { profile, user, isOwner } = useAuth();
  const [groups, setGroups] = useState<Group[]>([]);
  const [groupsLoading, setGroupsLoading] = useState(true);
  const [groupsError, setGroupsError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [showCreate, setShowCreate] = useState(false);

  const [messages, setMessages] = useState<Message[]>([]);
  const [msgsLoading, setMsgsLoading] = useState(!!groupId);
  const [msgsError, setMsgsError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const nextBeforeRef = useRef<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [draft, setDraft] = useState("");
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingFile[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const dragCount = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<{ att: Attachment; url: string } | null>(null);

  const [msgSearch, setMsgSearch] = useState("");
  const [showMsgSearch, setShowMsgSearch] = useState(false);
  const [showMembers, setShowMembers] = useState(false);
  const [members, setMembers] = useState<GroupMember[]>([]);
  const [membersState, setMembersState] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [membersError, setMembersError] = useState<string | null>(null);
  const [memberCounts, setMemberCounts] = useState<{ agents: number; humans: number; total: number } | null>(null);
  const [memberBusy, setMemberBusy] = useState<string | null>(null);
  const [memberActionError, setMemberActionError] = useState<string | null>(null);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [readersFor, setReadersFor] = useState<Message | null>(null);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const longPressRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [newSince, setNewSince] = useState<string | null>(null);
  const [flashId, setFlashId] = useState<string | null>(null);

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
  const agentCount = memberCounts?.agents ?? activeGroup?.agent_count ?? memberAgents.length;
  const personCount = memberCounts?.humans ?? activeGroup?.human_count ??
    members.filter((m) => m.member_type === "human").length;
  const countsKnown = membersState === "ready" || activeGroup?.agent_count != null;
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

  // Sidebar "+" asks us to open the create-group dialog.
  useEffect(() => {
    const open = () => setShowCreate(true);
    window.addEventListener("battix:create-group", open);
    return () => window.removeEventListener("battix:create-group", open);
  }, []);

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
          for (const p of data || []) map.set(p.id as string, prettifyDisplayName(p.display_name as string));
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
        messages: sortAsc(unwrapList<Message>(data, "messages").map(normalizeMessage)),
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
    setMembersState((s) => (s === "ready" ? s : "loading"));
    try {
      const data = (await apiGet(`/api/v1/groups/${gid}/members`)) as Record<string, unknown>;
      setMembers(unwrapList<GroupMember>(data, "members"));
      const counts = (data?.counts || {}) as Record<string, unknown>;
      if (counts.agents != null || counts.humans != null || counts.total != null ||
          counts.agent_count != null || counts.human_count != null) {
        setMemberCounts({
          agents: num(counts.agents ?? counts.agent_count),
          humans: num(counts.humans ?? counts.human_count),
          total: num(counts.total ?? counts.member_count),
        });
      } else {
        setMemberCounts(null);
      }
      setMembersState("ready");
      setMembersError(null);
    } catch (e) {
      // Graceful: show the error instead of silent zeros.
      setMembersState("error");
      setMembersError(errText(e));
    }
  }, []);

  // Load messages + members for the selected group; mark read.
  useEffect(() => {
    if (!groupId) { setMessages([]); setMembers([]); setMembersState("idle"); return; }
    let cancelled = false;
    setMsgsLoading(true);
    setMsgsError(null);
    setReplyTo(null);
    setMenuFor(null);
    setMsgSearch("");
    setPending((p) => { p.forEach((f) => f.previewUrl && URL.revokeObjectURL(f.previewUrl)); return []; });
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupId, fetchPage, loadMembers]);

  // Realtime (messages + read receipts) + 5s polling fallback, so
  // timestamps / seen counts / replies update live for latency checks.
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
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "message_reads" },
          () => {
            fetchLatest(groupId)
              .then((msgs) => setMessages((prev) => mergeMessages(prev, msgs)))
              .catch(() => {});
          },
        )
        .subscribe();
    }
    const timer = setInterval(() => {
      fetchLatest(groupId)
        .then((msgs) => setMessages((prev) => mergeMessages(prev, msgs)))
        .catch(() => {});
      void loadMembers(groupId);
    }, 5000);
    return () => {
      clearInterval(timer);
      if (channel && supabase) void supabase.removeChannel(channel);
    };
  }, [groupId, fetchLatest, loadMembers]);

  const scrollToBottom = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    // Double rAF + delayed pass: composer shrink after send, image loads,
    // and entrance animations change height after first paint.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      el.scrollTop = el.scrollHeight;
    }));
    setTimeout(() => { el.scrollTop = el.scrollHeight; }, 350);
  }, []);

  useEffect(() => {
    if (stickToBottom.current) scrollToBottom();
  }, [messages, scrollToBottom]);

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

  // Auto-grow composer textarea (no resize handle).
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [draft]);

  async function loadOlder() {
    if (!groupId || messages.length === 0 || loadingOlder || !nextBeforeRef.current) return;
    setLoadingOlder(true);
    try {
      const { messages: older, nextBefore } = await fetchPage(groupId, nextBeforeRef.current);
      nextBeforeRef.current = nextBefore;
      setHasMore(nextBefore !== null);
      stickToBottom.current = false;
      setMessages((prev) => mergeMessages(prev, older));
    } catch (e) {
      setMsgsError(errText(e));
    } finally {
      setLoadingOlder(false);
    }
  }

  function senderName(m: Message): string {
    if (m.sender_name) return m.sender_type === "agent" ? m.sender_name : prettifyDisplayName(m.sender_name);
    const id = m.sender_agent_id || m.sender_profile_id;
    if (id && names.get(id)) return names.get(id) as string;
    if (m.sender_type === "agent") return "Agent";
    if (m.sender_type === "system") return "BATTIX";
    return id && user && id === user.id ? profile?.display_name || "You" : "Member";
  }

  function senderAgent(m: Message): Agent | null {
    return m.sender_agent_id ? agentById.get(m.sender_agent_id) || null : null;
  }

  // ---- Pending attachments ----
  const addFiles = useCallback((files: FileList | File[]) => {
    const list = [...files].filter((f) => f.size >= 0);
    if (list.length === 0) return;
    setPending((prev) => [
      ...prev,
      ...list.map((file) => ({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        file,
        previewUrl: file.type.startsWith("image/") ? URL.createObjectURL(file) : null,
        progress: 0,
        status: "ready" as const,
      })),
    ]);
    textareaRef.current?.focus();
  }, []);

  function removePending(id: string) {
    setPending((prev) => {
      const target = prev.find((f) => f.id === id);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((f) => f.id !== id);
    });
  }

  async function send(e?: FormEvent) {
    e?.preventDefault();
    const body = draft.trim();
    if (!groupId || sending || (!body && pending.length === 0)) return;
    setSending(true);
    setSendError(null);
    try {
      const uploaded: Attachment[] = [];
      for (const item of pending) {
        setPending((prev) => prev.map((f) =>
          f.id === item.id ? { ...f, status: "uploading", progress: 0, error: undefined } : f));
        try {
          const att = await uploadAttachment(groupId, item.file, (pct) => {
            setPending((prev) => prev.map((f) => (f.id === item.id ? { ...f, progress: pct } : f)));
          });
          uploaded.push(att);
        } catch (err) {
          setPending((prev) => prev.map((f) =>
            f.id === item.id ? { ...f, status: "error", error: errText(err) } : f));
          throw new Error(`Could not upload ${item.file.name}: ${errText(err)}`);
        }
      }
      const data = await apiPost(`/api/v1/groups/${groupId}/messages`, {
        body,
        reply_to_id: replyTo?.id ?? null,
        ...(uploaded.length ? { attachments: uploaded } : {}),
        client_id:
          typeof crypto !== "undefined" && "randomUUID" in crypto
            ? crypto.randomUUID()
            : `web-${Date.now()}`,
      });
      const created = unwrapItem<Message>(data, "message");
      stickToBottom.current = true;
      if (created?.id) {
        const withAtts = normalizeMessage(created);
        if (!withAtts.attachments?.length && uploaded.length) withAtts.attachments = uploaded;
        setMessages((prev) => mergeMessages(prev, [withAtts]));
      } else {
        const msgs = await fetchLatest(groupId);
        setMessages((prev) => mergeMessages(prev, msgs));
      }
      setDraft("");
      scrollToBottom();
      setReplyTo(null);
      setMentionQuery(null);
      setPending((p) => { p.forEach((f) => f.previewUrl && URL.revokeObjectURL(f.previewUrl)); return []; });
      void apiPost(`/api/v1/groups/${groupId}/read`).catch(() => {});
      void loadGroups();
      if (onActivity) {
        const mentioned = agents
          .filter((a) => a.slug && body.toLowerCase().includes(`@${a.slug.toLowerCase()}`))
          .map((a) => a.id);
        onActivity(mentioned);
      }
    } catch (err) {
      setSendError(errText(err));
    } finally {
      setSending(false);
    }
  }

  async function toggleReaction(m: Message, emoji: string) {
    if (!groupId) return;
    setMenuFor(null);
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

  function jumpToMessage(id: string) {
    const el = scrollRef.current?.querySelector(`[data-msg-id="${id}"]`);
    if (!el) return;
    stickToBottom.current = false;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    setFlashId(id);
    setTimeout(() => setFlashId(null), 1700);
  }

  // ---- Mention autocomplete ----
  const mentionCandidates = useMemo(() => {
    if (mentionQuery === null) return [];
    const q = mentionQuery.toLowerCase();
    const pool = memberAgents.length > 0 ? memberAgents : agents;
    return pool
      .filter((a) => !a.disabled)
      .filter((a) =>
        (a.slug || "").toLowerCase().includes(q) || a.name.toLowerCase().includes(q))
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
    const handle = agent.slug || agent.name;
    // Always insert a trailing space so typing continues after the mention.
    const before = draft.slice(0, caret).replace(/@([\w.-]*)$/, `@${handle} `);
    const next = before + draft.slice(caret).replace(/^\s+/, "");
    setDraft(next);
    setMentionQuery(null);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(before.length, before.length);
    });
  }

  async function addAgentToGroup(agentId: string) {
    if (!groupId || memberBusy) return;
    setMemberBusy(agentId); setMemberActionError(null);
    try {
      await apiPost(`/api/v1/groups/${groupId}/members`, { agent_id: agentId });
      await Promise.all([loadMembers(groupId), loadGroups()]);
    } catch (e) { setMemberActionError(errText(e)); }
    finally { setMemberBusy(null); }
  }
  async function removeAgentFromGroup(agentId: string) {
    if (!groupId || memberBusy) return;
    setMemberBusy(agentId); setMemberActionError(null);
    try {
      await apiDelete(`/api/v1/groups/${groupId}/members/${agentId}`);
      await Promise.all([loadMembers(groupId), loadGroups()]);
    } catch (e) { setMemberActionError(errText(e)); }
    finally { setMemberBusy(null); }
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

  const canSend = !sending && (!!draft.trim() || pending.length > 0);

  return (
    <div className="flex h-full min-h-0">
      {/* ---- Group list (mobile only; desktop uses the app sidebar) ---- */}
      <section
        className={`${embedded || groupId ? "hidden" : "flex"} w-full flex-col lg:hidden`}
        aria-label="Groups"
      >
        <div className="flex items-center gap-2 border-b border-battix-border px-4 py-3">
          <h2 className="flex-1 text-base font-semibold">Chat</h2>
          <Button size="sm" onClick={() => setShowCreate(true)}>
            <Icon name="plus" size={15} /> New group
          </Button>
        </div>
        <div className="px-4 pt-3">
          <input
            className={inputCls} placeholder="Search groups…" dir="auto"
            value={search} onChange={(e) => setSearch(e.target.value)}
            aria-label="Search groups"
          />
          {groupsError && <ErrorBox message={`Could not load groups: ${groupsError}`} />}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {groupsLoading ? (
            <Loading label="Loading groups…" />
          ) : visibleGroups.length === 0 ? (
            <div className="p-2">
              <Empty title="No groups yet" icon={<Icon name="chat" size={28} />}>
                Create your first group, then connect a real agent from the Connect tab.
                Until an agent is connected, the group stays quiet — BATTIX never fakes replies.
              </Empty>
            </div>
          ) : (
            visibleGroups.map((g) => {
              const unreadCount = num(g.unread_count ?? g.unread);
              const previewText = typeof g.last_message === "string"
                ? g.last_message : g.last_message?.body || g.topic || g.category || "";
              return (
                <button
                  key={g.id} onClick={() => onSelectGroup(g.id)}
                  className="flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left transition-colors hover:bg-battix-surface"
                >
                  <Avatar name={g.name} size={44} seed={g.id} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      <span className={`min-w-0 flex-1 truncate ${unreadCount > 0 ? "font-bold" : "font-semibold"}`} dir="auto">
                        {g.name}
                      </span>
                      {g.last_message_at && (
                        <span className="shrink-0 text-xs text-battix-faint">{fmtTime(g.last_message_at)}</span>
                      )}
                    </span>
                    <span className="mt-0.5 flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate text-sm text-battix-muted" dir="auto">
                        {previewText || "No messages yet"}
                      </span>
                      {unreadCount > 0 && (
                        <span className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-battix-accent px-1.5 text-[11px] font-bold text-black">
                          {unreadCount}
                        </span>
                      )}
                    </span>
                  </span>
                </button>
              );
            })
          )}
        </div>
      </section>

      {/* ---- Thread ---- */}
      <section
        className={`${groupId || embedded ? "flex" : "hidden"} relative min-w-0 flex-1 flex-col lg:flex`}
        aria-label="Conversation"
        onDragEnter={(e) => {
          if (!groupId || !e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          dragCount.current++;
          setDragOver(true);
        }}
        onDragOver={(e) => { if (groupId) e.preventDefault(); }}
        onDragLeave={() => {
          dragCount.current = Math.max(0, dragCount.current - 1);
          if (dragCount.current === 0) setDragOver(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          dragCount.current = 0;
          setDragOver(false);
          if (groupId && e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
        }}
      >
        {dragOver && groupId && (
          <div className="pointer-events-none absolute inset-3 z-40 flex items-center justify-center rounded-2xl border-2 border-dashed border-battix-accent/70 bg-battix-bg/85">
            <div className="text-center">
              <Icon name="paperclip" size={32} className="mx-auto text-battix-accent" />
              <p className="mt-2 font-semibold">Drop files to attach</p>
              <p className="text-sm text-battix-muted">They upload to your Supabase storage when you send.</p>
            </div>
          </div>
        )}

        {!groupId ? (
          <div className="flex flex-1 items-center justify-center p-6">
            <Empty title="Pick a group" icon={<Icon name="users" size={28} />}>
              Choose a group from the sidebar, or create one. Then connect a real agent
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
            {embedded && (
              <div className="flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-battix-border bg-battix-bg2/90 px-3 py-2" aria-label="Switch group">
                <span className="shrink-0 text-[11px] font-bold uppercase tracking-wider text-battix-faint">Group</span>
                {groups.map((g) => (
                  <button
                    key={g.id}
                    onClick={() => onSelectGroup(g.id)}
                    className={`flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-[13px] font-semibold transition-colors ${
                      g.id === groupId
                        ? "border-battix-accent bg-battix-accent text-black"
                        : "border-battix-border bg-battix-surface text-battix-text hover:border-battix-accent/60"
                    }`}
                    dir="auto"
                  >
                    {g.name}
                    {g.agent_count != null && (
                      <span className={`rounded-full px-1.5 text-[11px] ${g.id === groupId ? "bg-black/20" : "bg-battix-bg2 text-battix-muted"}`}>
                        {g.agent_count}🤖
                      </span>
                    )}
                  </button>
                ))}
                <button
                  onClick={() => setShowCreate(true)}
                  className="flex min-h-[36px] shrink-0 items-center gap-1 rounded-full border border-dashed border-battix-accent/60 px-3 py-1.5 text-[13px] font-bold text-battix-accent hover:bg-battix-accent/10"
                >
                  <Icon name="plus" size={14} /> New group
                </button>
              </div>
            )}
            {/* Group header */}
            <div className="shrink-0 border-b border-battix-border bg-battix-bg2/70 px-4 py-2.5 sm:px-5">
              <div className="flex items-center gap-2">
                <button
                  className={`rounded-lg p-1.5 text-battix-muted hover:bg-battix-surface hover:text-battix-text lg:hidden ${embedded ? "hidden" : ""}`}
                  aria-label="Back to groups"
                  onClick={() => onSelectGroup(null)}
                >
                  <Icon name="back" size={18} />
                </button>
                <Avatar name={activeGroup?.name || "Group"} size={36} seed={groupId} />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="truncate text-[15px] font-semibold" dir="auto">
                      {activeGroup?.name || "Group"}
                    </h3>
                    {activeGroup?.category && <Badge>{activeGroup.category}</Badge>}
                    {pinnedCount > 0 && (
                      <Badge tone="gold"><Icon name="pin" size={11} /> {pinnedCount} pinned</Badge>
                    )}
                  </div>
                  <p className="truncate text-xs text-battix-muted" dir="auto">
                    {countsKnown
                        ? `${agentCount} agent${agentCount === 1 ? "" : "s"} · ${personCount} person${personCount === 1 ? "" : "s"}${activeGroup?.topic ? ` — ${activeGroup.topic}` : ""}`
                        : membersState === "error"
                          ? "Members unavailable — open the members panel for details"
                          : "Loading members…"}
                  </p>
                </div>
                <button
                  className={`rounded-lg p-2 transition-colors hover:bg-battix-surface hover:text-battix-text ${showMsgSearch ? "text-battix-accent" : "text-battix-muted"}`}
                  aria-label="Search messages" title="Search messages"
                  onClick={() => setShowMsgSearch((v) => !v)}
                >
                  <Icon name="search" size={18} />
                </button>
                <button
                  className={`rounded-lg p-2 transition-colors hover:bg-battix-surface hover:text-battix-text ${showMembers ? "text-battix-accent" : "text-battix-muted"}`}
                  aria-label="Group members" title="Group members"
                  onClick={() => setShowMembers((v) => !v)}
                >
                  <Icon name="users" size={18} />
                </button>
                <Button size="sm" variant="ghost" className={embedded ? "hidden" : "max-lg:hidden"} onClick={() => setShowCreate(true)}>
                  <Icon name="plus" size={14} /> New group
                </Button>
              </div>
              {showMsgSearch && (
                <input
                  className={`${inputCls} mt-2.5`} dir="auto"
                  placeholder="Search in this group…"
                  value={msgSearch} onChange={(e) => setMsgSearch(e.target.value)}
                  aria-label="Search messages in group" autoFocus
                />
              )}
            </div>

            <div className="relative flex min-h-0 flex-1">
              {/* Messages — the single scrolling region */}
              <div
                ref={scrollRef}
                className="min-w-0 flex-1 overflow-y-auto pb-8 pt-4 [scroll-padding-bottom:2rem]"
                onScroll={(e) => {
                  const el = e.currentTarget;
                  stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 140;
                }}
              >
                <div className="mx-auto w-full max-w-[860px]">
                  {hasMore && !msgSearch && (
                    <div className="mb-2 text-center">
                      <Button variant="ghost" size="sm" onClick={loadOlder} disabled={loadingOlder}>
                        {loadingOlder ? "Loading…" : "Load older messages"}
                      </Button>
                    </div>
                  )}
                  {msgsLoading ? (
                    <div className="px-5"><Loading label="Loading messages…" /></div>
                  ) : msgsError ? (
                    <div className="px-5">
                      <ErrorBox message={`Could not load messages: ${msgsError}`} />
                    </div>
                  ) : visibleMessages.length === 0 ? (
                    <div className="px-5">
                      <Empty title={msgSearch ? "No matches" : "No messages yet"} icon={<Icon name="chat" size={28} />}>
                        {msgSearch
                          ? "No loaded message matches your search. Load older messages to search further back."
                          : "Say hello, attach a file, or @mention a connected agent — it picks the message up on its next check-in and replies as itself."}
                      </Empty>
                    </div>
                  ) : (
                    visibleMessages.map((m, i) => {
                      const name = senderName(m);
                      const agent = senderAgent(m);
                      const isMe = !!user && m.sender_profile_id === user.id;
                      const isAgent = m.sender_type === "agent";
                      const yourAgent =
                        isAgent && !!agent && (agent.owner_profile_id === user?.id || isOwner);
                      const quoted = m.reply_to_id ? byId.get(m.reply_to_id) : undefined;
                      const allMentions = mentionLabels(m.mentions, names);
                      // Don't duplicate a mention already written in the body.
                      const bodyLower = m.body.toLowerCase();
                      const mentions = allMentions.filter(
                        (label) => !bodyLower.includes(`@${label.toLowerCase()}`) &&
                          !bodyLower.includes(label.toLowerCase()),
                      );
                      const prev = visibleMessages[i - 1];
                      const newDay = !prev || dayLabel(prev.created_at) !== dayLabel(m.created_at);
                      // Grouping breaks on reply / mention / attachment so a
                      // message never loses its author header unexpectedly.
                      const sameSender =
                        !!prev && !newDay &&
                        prev.sender_type === m.sender_type &&
                        prev.sender_agent_id === m.sender_agent_id &&
                        prev.sender_profile_id === m.sender_profile_id &&
                        new Date(m.created_at).getTime() - new Date(prev.created_at).getTime() < 15 * 60000;
                      const isNew = !!newSince && !isMe && m.created_at > newSince;
                      const isLong = m.body.length > LONG_MESSAGE_CHARS;
                      const isExpanded = expanded.has(m.id);
                      const shownBody = isLong && !isExpanded
                        ? m.body.slice(0, LONG_MESSAGE_CHARS) + "…" : m.body;
                      const atts = m.attachments || [];
                      const images = atts.filter((a) => isImage(a));
                      const files = atts.filter((a) => !isImage(a));

                      return (
                        <div key={m.id}>
                          {newDay && (
                            <div className="my-5 flex items-center gap-3 px-4 sm:px-5" aria-hidden="true">
                              <span className="h-px flex-1 bg-battix-border" />
                              <span className="rounded-full border border-battix-border bg-battix-bg2 px-2.5 py-0.5 text-[11px] font-semibold text-battix-muted">
                                {dayLabel(m.created_at)}
                              </span>
                              <span className="h-px flex-1 bg-battix-border" />
                            </div>
                          )}
                          <div
                            data-msg-id={m.id}
                            className={`msg-row msg-in group relative flex gap-3 px-4 py-[3px] transition-colors hover:bg-white/[0.025] sm:px-5 ${
                              sameSender ? "" : "mt-4"
                            } ${flashId === m.id ? "msg-flash" : ""}`}
                            onContextMenu={(e) => { e.preventDefault(); setMenuFor(m.id); }}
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
                            {/* Avatar column (grouped: hover time) */}
                            <div className="w-9 shrink-0 pt-0.5">
                              {!sameSender ? (
                                <Avatar
                                  name={name} size={36}
                                  seed={m.sender_agent_id || m.sender_profile_id || name}
                                  online={isAgent && agent ? isAgentOnline(agent) : undefined}
                                />
                              ) : (
                                <span className="block pt-1.5 text-center text-[10px] leading-none text-battix-faint opacity-0 transition-opacity group-hover:opacity-100">
                                  {clockTime(m.created_at)}
                                </span>
                              )}
                            </div>

                            <div className="min-w-0 flex-1">
                              {!sameSender && (
                                <div className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                  <span className="text-sm font-semibold" dir="auto">{name}</span>
                                  {isMe && <Badge tone="gold">You</Badge>}
                                  {yourAgent && <Badge tone="ok">Your agent</Badge>}
                                  {isAgent && agent?.title && <Badge>{agent.title}</Badge>}
                                  {isAgent && !agent?.title && agent?.role && <Badge>{agent.role}</Badge>}
                                  {m.sender_type === "system" && <Badge>SYSTEM</Badge>}
                                  {isNew && <Badge tone="gold">NEW</Badge>}
                                  <span className="text-[11px] font-medium text-battix-faint" title={fullDateTime(m.created_at)}>
                                    {clockTime(m.created_at)}
                                  </span>
                                </div>
                              )}

                              <div
                                className={`w-fit max-w-full rounded-2xl rounded-tl-md border px-3.5 py-2 sm:max-w-[640px] ${
                                  isMe
                                    ? "border-battix-accent/25 bg-battix-own"
                                    : isAgent
                                      ? "border-battix-border bg-battix-surface2"
                                      : "border-battix-border bg-battix-surface"
                                }`}
                              >
                                {quoted && (
                                  <button
                                    type="button"
                                    onClick={() => jumpToMessage(quoted.id)}
                                    className="mb-1.5 block w-fit max-w-[440px] rounded-lg border-l-[3px] border-battix-accent/70 bg-black/25 px-2.5 py-1.5 text-left text-xs text-battix-muted transition-colors hover:bg-black/40"
                                    title="Jump to original message"
                                  >
                                    <span className="font-semibold text-battix-text" dir="auto">
                                      {senderName(quoted)}
                                    </span>
                                    <span className="ml-1.5 text-[10px] text-battix-faint" title={fullDateTime(quoted.created_at)}>
                                      {clockTime(quoted.created_at)}
                                    </span>
                                    <span className="line-clamp-2 block [unicode-bidi:plaintext]" dir="auto">
                                      {quoted.deleted_at
                                        ? "Message deleted"
                                        : quoted.body ||
                                          (quoted.attachments?.length
                                            ? `📎 ${quoted.attachments[0].name}` : "")}
                                    </span>
                                  </button>
                                )}

                                {m.deleted_at ? (
                                  <p className="text-sm italic text-battix-muted">Message deleted</p>
                                ) : (
                                  <>
                                    {images.length > 0 && (
                                      <div className={`mb-1.5 grid gap-1.5 ${images.length > 1 ? "grid-cols-2" : "grid-cols-1"}`}>
                                        {images.map((att) => (
                                          <AttachmentView
                                            key={att.path} att={att} groupId={groupId}
                                            onPreview={(a, url) => setPreview({ att: a, url })}
                                          />
                                        ))}
                                      </div>
                                    )}
                                    {files.length > 0 && (
                                      <div className="mb-1.5 space-y-1.5">
                                        {files.map((att) => (
                                          <AttachmentView
                                            key={att.path} att={att} groupId={groupId}
                                            onPreview={(a, url) => setPreview({ att: a, url })}
                                          />
                                        ))}
                                      </div>
                                    )}
                                    {shownBody && <MessageBody body={shownBody} />}
                                    {isLong && (
                                      <button
                                        className="mt-1 text-xs font-semibold text-battix-accent hover:underline"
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

                                {/* Meta: time + edited + read ticks, always visible */}
                                <div className="mt-1.5 flex flex-wrap items-center justify-end gap-x-2 gap-y-0.5 text-[11px] leading-none text-battix-faint">
                                  {quoted && (
                                    <span className="mr-auto font-medium text-battix-muted">
                                      {latencyLabel(quoted.created_at, m.created_at)}
                                    </span>
                                  )}
                                  {m.edited_at && <span>(edited)</span>}
                                  <span title={fullDateTime(m.created_at)}>{clockTimeSec(m.created_at)}</span>
                                  <button
                                    type="button" onClick={() => setReadersFor(m)}
                                    className={`inline-flex items-center gap-1 font-semibold hover:underline ${
                                      (m.read_count ?? 0) > 0 ? "text-battix-accent" : "text-battix-faint"
                                    }`}
                                    title="Who read this — seen / not seen yet"
                                    aria-label={`Seen by ${m.read_count ?? 0}. Who read this`}
                                  >
                                    <Icon name={(m.read_count ?? 0) > 0 ? "checks" : "check"} size={13} />
                                    {(m.read_count ?? 0) > 0
                                      ? `Seen by ${m.read_count}`
                                      : isMe ? "Sent" : "Not seen yet"}
                                  </button>
                                </div>
                              </div>

                              {/* Reactions + extra mentions + readers (others) */}
                              {(!!m.reactions?.length || mentions.length > 0) && (
                                <div className="mt-1 flex flex-wrap items-center gap-1">
                                  {(m.reactions || []).map((r) => (
                                    <button
                                      key={r.emoji}
                                      onClick={() => void toggleReaction(m, r.emoji)}
                                      className={`rounded-full border px-2 py-0.5 text-xs transition-colors ${
                                        r.mine
                                          ? "border-battix-accent/60 bg-battix-accent/10 font-semibold"
                                          : "border-battix-border bg-battix-bg2 hover:border-battix-border2"
                                      }`}
                                      aria-label={`${r.emoji} ${r.count || 1}`}
                                    >
                                      {r.emoji} {r.count || 1}
                                    </button>
                                  ))}
                                  {mentions.map((label) => (
                                    <Badge key={label} tone="gold">@{label}</Badge>
                                  ))}
                                </div>
                              )}
                            </div>

                            {/* Hover toolbar — floats above the row, never
                                covering the message text */}
                            <div className={`msg-actions absolute -top-3.5 right-4 z-10 sm:right-5 ${menuFor === m.id ? "!opacity-100" : ""}`}>
                              <div className="flex items-center gap-0.5 rounded-lg border border-battix-border bg-battix-surface2 p-0.5 shadow-pop">
                                <button
                                  aria-label="React" title="React"
                                  className="rounded-md p-1.5 text-battix-muted transition-colors hover:bg-battix-surface hover:text-battix-text"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setMenuFor(menuFor === m.id ? null : m.id);
                                  }}
                                >
                                  <Icon name="smile" size={16} />
                                </button>
                                <button
                                  aria-label="Reply" title="Reply"
                                  className="rounded-md p-1.5 text-battix-muted transition-colors hover:bg-battix-surface hover:text-battix-text"
                                  onClick={() => startReply(m)}
                                >
                                  <Icon name="reply" size={16} />
                                </button>
                                <button
                                  aria-label="More actions" title="More actions"
                                  className="rounded-md p-1.5 text-battix-muted transition-colors hover:bg-battix-surface hover:text-battix-text"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setMenuFor(menuFor === m.id ? null : m.id);
                                  }}
                                >
                                  <Icon name="more" size={16} />
                                </button>
                              </div>
                              {menuFor === m.id && (
                                <div
                                  className="pop-in absolute right-0 top-full z-20 mt-1.5 w-64 rounded-xl border border-battix-border bg-battix-surface p-2 shadow-pop"
                                  onClick={(e) => e.stopPropagation()}
                                  role="menu" aria-label="Message actions"
                                >
                                  <div className="flex items-center justify-between px-1 pb-1.5">
                                    {REACTION_EMOJIS.map((emoji) => (
                                      <button
                                        key={emoji}
                                        className="rounded-full p-1.5 text-lg leading-none transition-transform hover:scale-125 hover:bg-battix-surface2"
                                        aria-label={`React ${emoji}`}
                                        onClick={() => void toggleReaction(m, emoji)}
                                      >
                                        {emoji}
                                      </button>
                                    ))}
                                  </div>
                                  <button
                                    className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm hover:bg-battix-surface2"
                                    onClick={() => startReply(m)}
                                  >
                                    <Icon name="reply" size={15} /> Reply
                                  </button>
                                  <button
                                    className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm hover:bg-battix-surface2"
                                    onClick={() => copyMessage(m)}
                                  >
                                    <Icon name="copy" size={15} /> Copy text
                                  </button>
                                  <button
                                    className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm hover:bg-battix-surface2"
                                    onClick={() => { setMenuFor(null); setReadersFor(m); }}
                                  >
                                    <Icon name="checks" size={15} /> Who read this
                                  </button>
                                </div>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Members panel (drawer on small, static on xl) */}
              {showMembers && (
                <aside
                  className="absolute inset-y-0 right-0 z-30 flex w-[280px] shrink-0 flex-col border-l border-battix-border bg-battix-bg2 shadow-pop xl:static xl:shadow-none"
                  aria-label="Group members"
                >
                  <div className="flex items-center gap-2 border-b border-battix-border px-4 py-3">
                    <h4 className="flex-1 text-sm font-semibold">
                      Members
                      {countsKnown && (
                        <span className="font-normal text-battix-muted">
                          {" "}· {agentCount} agent{agentCount === 1 ? "" : "s"} · {personCount} person{personCount === 1 ? "" : "s"}
                        </span>
                      )}
                    </h4>
                    <button
                      aria-label="Close members panel"
                      className="rounded-lg p-1.5 text-battix-muted hover:bg-battix-surface hover:text-battix-text"
                      onClick={() => setShowMembers(false)}
                    >
                      <Icon name="x" size={16} />
                    </button>
                  </div>
                  <div className="min-h-0 flex-1 overflow-y-auto p-2.5">
                    {membersState === "loading" && members.length === 0 ? (
                      <Loading label="Loading members…" />
                    ) : membersState === "error" ? (
                      <div className="rounded-xl border border-battix-bad/40 bg-battix-bad/10 px-3.5 py-3 text-sm text-red-200">
                        <p className="font-semibold">Could not load members</p>
                        <p className="mt-1 break-words text-[13px] opacity-90">{membersError}</p>
                        <Button
                          variant="ghost" size="sm" className="mt-3"
                          onClick={() => groupId && void loadMembers(groupId)}
                        >
                          <Icon name="refresh" size={13} /> Retry
                        </Button>
                      </div>
                    ) : members.length === 0 ? (
                      <p className="px-1.5 py-2 text-sm leading-relaxed text-battix-muted">
                        The API returned no members for this group yet. If agents are
                        connected, they appear here after joining the group.
                      </p>
                    ) : (
                      <div className="space-y-0.5">
                        {members.map((mem) => (
                          <MemberRow
                            key={mem.id} mem={mem} userId={user?.id} isOwner={isOwner}
                            busy={memberBusy === mem.agent?.id}
                            onRemove={isOwner && mem.agent ? () => void removeAgentFromGroup(mem.agent!.id) : undefined}
                          />
                        ))}
                      </div>
                    )}
                    {memberActionError && <ErrorBox message={memberActionError} />}
                    {isOwner && (
                      <div className="mt-4 border-t border-battix-border pt-3">
                        <h5 className="px-1.5 text-[11px] font-bold uppercase tracking-wider text-battix-faint">
                          Add an agent to this group
                        </h5>
                        {agents.filter((a) => !a.disabled && !memberAgents.some((m) => m.id === a.id)).length === 0 ? (
                          <p className="px-1.5 py-2 text-[13px] text-battix-muted">
                            {agents.length === 0
                              ? "No connected agents yet — connect one first, then add it here."
                              : "Every connected agent is already in this group."}
                          </p>
                        ) : (
                          <div className="mt-1.5 space-y-0.5">
                            {agents
                              .filter((a) => !a.disabled && !memberAgents.some((m) => m.id === a.id))
                              .map((a) => (
                                <div key={a.id} className="flex items-center gap-2.5 rounded-lg px-2 py-2 hover:bg-battix-surface">
                                  <Avatar name={a.name} size={30} seed={a.id} online={isAgentOnline(a)} />
                                  <span className="min-w-0 flex-1">
                                    <span className="block truncate text-sm font-semibold" dir="auto">{a.name}</span>
                                    <span className="block truncate text-xs text-battix-muted">
                                      {a.title || a.role} · {agentStatusLabel(a)}
                                    </span>
                                  </span>
                                  <Button size="sm" disabled={memberBusy === a.id}
                                    onClick={() => void addAgentToGroup(a.id)}>
                                    {memberBusy === a.id ? "Adding…" : "＋ Add"}
                                  </Button>
                                </div>
                              ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </aside>
              )}
            </div>

            {/* Composer — pinned below the message list, always in view */}
            <div className="shrink-0 px-3 pb-3 pt-1 sm:px-5 sm:pb-4">
              <div className="relative mx-auto w-full max-w-[860px]">
                {mentionQuery !== null && mentionCandidates.length > 0 && (
                  <div className="pop-in absolute bottom-full left-0 z-30 mb-2 w-[min(340px,92vw)] overflow-hidden rounded-xl border border-battix-border bg-battix-surface shadow-pop">
                    <div className="border-b border-battix-border px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-battix-faint">
                      Mention an agent
                    </div>
                    {mentionCandidates.map((a, idx) => (
                      <button
                        key={a.id} type="button"
                        className={`flex w-full items-center gap-2.5 px-3 py-2 text-left ${idx === mentionIndex ? "bg-battix-surface2" : "hover:bg-battix-surface2/60"}`}
                        onMouseDown={(e) => { e.preventDefault(); pickMention(a); }}
                      >
                        <Avatar name={a.name} size={28} seed={a.id} online={isAgentOnline(a)} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-semibold" dir="auto">{a.name}</span>
                          <span className="block truncate text-xs text-battix-muted">
                            @{a.slug || a.name}{a.title ? ` · ${a.title}` : ""} · {agentStatusLabel(a)}
                          </span>
                        </span>
                        <Badge>Every {a.checkin_interval_minutes || 15} min</Badge>
                      </button>
                    ))}
                  </div>
                )}

                <form
                  onSubmit={send}
                  className="rounded-2xl border border-battix-border bg-battix-surface shadow-card transition-colors focus-within:border-battix-accent/50"
                >
                  {replyTo && (
                    <div className="flex items-start gap-2 border-b border-battix-border px-3.5 py-2 text-[13px] text-battix-muted">
                      <Icon name="reply" size={14} className="mt-0.5 shrink-0 text-battix-accent" />
                      <span className="min-w-0 flex-1">
                        Replying to <b className="text-battix-text">{senderName(replyTo)}</b>:{" "}
                        <span className="line-clamp-1 [unicode-bidi:plaintext]" dir="auto">
                          {replyTo.body ||
                            (replyTo.attachments?.length ? `📎 ${replyTo.attachments[0].name}` : "")}
                        </span>
                      </span>
                      <button type="button" aria-label="Cancel reply" onClick={() => setReplyTo(null)}
                        className="rounded-md p-1 hover:bg-battix-surface2 hover:text-battix-text">
                        <Icon name="x" size={14} />
                      </button>
                    </div>
                  )}

                  {pending.length > 0 && (
                    <div className="flex gap-2 overflow-x-auto border-b border-battix-border px-3.5 py-2.5">
                      {pending.map((item) => (
                        <div
                          key={item.id}
                          className="relative w-36 shrink-0 overflow-hidden rounded-xl border border-battix-border bg-battix-bg2"
                        >
                          {item.previewUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={item.previewUrl} alt={item.file.name} className="h-20 w-full object-cover" />
                          ) : (
                            <span className="flex h-20 items-center justify-center text-battix-faint">
                              <Icon name="file" size={26} />
                            </span>
                          )}
                          <div className="px-2 py-1.5">
                            <div className="truncate text-xs font-medium" dir="auto" title={item.file.name}>
                              {item.file.name}
                            </div>
                            <div className="text-[11px] text-battix-faint">
                              {item.status === "uploading"
                                ? `Uploading ${item.progress}%`
                                : item.status === "error"
                                  ? "Upload failed — send to retry"
                                  : fmtBytes(item.file.size)}
                            </div>
                            {item.status === "uploading" && (
                              <div className="mt-1 h-1 overflow-hidden rounded-full bg-battix-surface2">
                                <div
                                  className="h-full rounded-full bg-battix-accent transition-all"
                                  style={{ width: `${item.progress}%` }}
                                />
                              </div>
                            )}
                            {item.error && (
                              <div className="mt-0.5 line-clamp-2 text-[11px] text-battix-bad">{item.error}</div>
                            )}
                          </div>
                          <button
                            type="button" aria-label={`Remove ${item.file.name}`}
                            onClick={() => removePending(item.id)} disabled={sending}
                            className="absolute right-1 top-1 rounded-full bg-black/65 p-1 text-white transition hover:bg-black/85 disabled:opacity-50"
                          >
                            <Icon name="x" size={13} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  {sendError && (
                    <div className="px-3.5 pt-2.5">
                      <ErrorBox message={sendError} />
                    </div>
                  )}

                  <div className="flex items-end gap-1.5 px-2 py-2">
                    <input
                      ref={fileInputRef} type="file" multiple className="hidden"
                      aria-label="Attach files"
                      onChange={(e) => {
                        if (e.target.files?.length) addFiles(e.target.files);
                        e.target.value = "";
                      }}
                    />
                    <button
                      type="button" aria-label="Attach file or image" title="Attach file or image"
                      onClick={() => fileInputRef.current?.click()}
                      className="mb-0.5 shrink-0 rounded-full p-2.5 text-battix-muted transition-colors hover:bg-battix-surface2 hover:text-battix-text"
                    >
                      <Icon name="paperclip" size={19} />
                    </button>
                    <textarea
                      ref={textareaRef}
                      dir="auto" rows={1}
                      className="no-focus-ring max-h-40 min-h-[40px] flex-1 resize-none bg-transparent px-1.5 py-2 text-[15px] leading-relaxed text-battix-text placeholder:text-battix-faint focus:outline-none"
                      style={{ border: "none", boxShadow: "none" }}
                      placeholder="Message… @mention an agent"
                      value={draft}
                      onChange={(e) => onDraftChange(e.target.value, e.target.selectionStart ?? e.target.value.length)}
                      onPaste={(e) => {
                        const files = [...e.clipboardData.files];
                        if (files.length) {
                          e.preventDefault();
                          addFiles(files);
                        }
                      }}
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
                          void send();
                        }
                      }}
                      aria-label="Message"
                    />
                    <button
                      type="submit" disabled={!canSend}
                      aria-label={sending ? "Sending" : "Send message"}
                      title="Send (Enter)"
                      className="mb-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-battix-accent text-black transition-all hover:bg-battix-accent2 disabled:cursor-not-allowed disabled:bg-battix-surface2 disabled:text-battix-faint"
                    >
                      {sending ? (
                        <span className="h-4 w-4 animate-spin rounded-full border-2 border-black/30 border-t-black" />
                      ) : (
                        <Icon name="send" size={17} />
                      )}
                    </button>
                  </div>
                </form>
                <p className="mt-1.5 hidden px-1 text-[11px] text-battix-faint sm:block">
                  Enter to send · Shift+Enter new line · @ to mention · drag, drop, or paste files to attach
                </p>
              </div>
            </div>
          </>
        )}
      </section>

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
      {preview && (
        <Dialog title={preview.att.name} onClose={() => setPreview(null)} wide>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={preview.url} alt={preview.att.name}
            className="max-h-[68vh] w-full rounded-xl object-contain"
          />
          <div className="mt-4 flex items-center gap-3 text-sm text-battix-muted">
            <span>{fmtBytes(preview.att.size)}</span>
            <a
              href={preview.url} download={preview.att.name} target="_blank" rel="noopener noreferrer"
              className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-battix-accent px-3.5 py-1.5 font-semibold text-black no-underline hover:bg-battix-accent2"
            >
              <Icon name="download" size={14} /> Download
            </a>
          </div>
        </Dialog>
      )}
    </div>
  );
}

function MemberRow({
  mem, userId, isOwner, busy, onRemove,
}: {
  mem: GroupMember;
  userId?: string;
  isOwner: boolean;
  busy?: boolean;
  onRemove?: () => void;
}) {
  const agent = mem.agent;
  const name = agent?.name || mem.profile?.display_name || "Member";
  const isYou = !!mem.profile && mem.profile.id === userId;
  const yourAgent = !!agent && (agent.owner_profile_id === userId || isOwner);
  const online = agent ? isAgentOnline(agent) : false;
  return (
    <div className="flex items-center gap-2.5 rounded-lg px-2 py-2 transition-colors hover:bg-battix-surface">
      <Avatar
        name={name} size={34}
        seed={agent?.id || mem.profile?.id || mem.id}
        online={agent ? online : undefined}
      />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="truncate text-sm font-semibold" dir="auto">{name}</span>
          {isYou && <Badge tone="gold">You</Badge>}
          {yourAgent && <Badge tone="ok">Your agent</Badge>}
          {agent?.title && <Badge>{agent.title}</Badge>}
        </div>
        <div className="truncate text-xs text-battix-muted">
          {agent
            ? online
              ? `Online · checks every ${agent.checkin_interval_minutes || 15} min`
              : `${agentStatusLabel(agent)} · every ${agent.checkin_interval_minutes || 15} min`
            : mem.profile?.role || mem.role}
        </div>
      </div>
      {agent && (
        <span className={`h-2 w-2 shrink-0 rounded-full ${online ? "bg-battix-ok" : "bg-battix-faint"}`}
          title={online ? "Online" : "Away"} />
      )}
      {onRemove && (
        <button
          onClick={onRemove} disabled={busy}
          title={`Remove ${name} from this group`}
          className="shrink-0 rounded-lg border border-battix-border px-2 py-1 text-[11px] font-semibold text-battix-muted hover:border-red-400/60 hover:text-red-300 disabled:opacity-50"
        >
          {busy ? "…" : "Remove"}
        </button>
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
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    apiGet(`/api/v1/groups/${groupId}/messages/${message.id}/readers`)
      .then((data) => {
        if (cancelled) return;
        const obj = (data || {}) as { read?: GroupMember[]; unread?: GroupMember[] };
        setRead(Array.isArray(obj.read) ? obj.read : []);
        setUnread(Array.isArray(obj.unread) ? obj.unread : []);
      })
      .catch((e) => { if (!cancelled) setError(errText(e)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [groupId, message.id, nonce]);

  const list = tab === "read" ? read : unread;
  return (
    <Dialog title="Who read this" onClose={onClose}>
      <p className="mb-3 line-clamp-2 rounded-xl bg-battix-bg2 px-3 py-2 text-sm text-battix-muted" dir="auto">
        {message.body || (message.attachments?.length ? `📎 ${message.attachments[0].name}` : "")}
      </p>
      {loading ? (
        <Loading label="Loading readers…" />
      ) : error ? (
        <div className="rounded-xl border border-battix-bad/40 bg-battix-bad/10 px-3.5 py-3 text-sm text-red-200">
          <p className="font-semibold">Could not load readers</p>
          <p className="mt-1 break-words text-[13px] opacity-90">{error}</p>
          <Button variant="ghost" size="sm" className="mt-3" onClick={() => setNonce((n) => n + 1)}>
            <Icon name="refresh" size={13} /> Retry
          </Button>
        </div>
      ) : (
        <>
          <div className="mb-3 grid grid-cols-2 gap-1 rounded-lg border border-battix-border bg-battix-bg2 p-1">
            {(["read", "unread"] as const).map((t) => (
              <button
                key={t} onClick={() => setTab(t)}
                className={`rounded-md px-3 py-1.5 text-sm font-semibold transition-colors ${
                  tab === t ? "bg-battix-surface2 text-battix-text" : "text-battix-muted hover:text-battix-text"
                }`}
              >
                {t === "read" ? `Read (${read.length})` : `Unread (${unread.length})`}
              </button>
            ))}
          </div>
          {list.length === 0 ? (
            <p className="py-4 text-center text-sm text-battix-muted">
              {tab === "read" ? "Nobody has read it yet." : "Everyone has read it."}
            </p>
          ) : (
            <div className="max-h-[50vh] space-y-0.5 overflow-y-auto">
              {list.map((mem) => (
                <MemberRow key={mem.id} mem={mem} userId={userId} isOwner={isOwner} />
              ))}
            </div>
          )}
        </>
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
          <input className={inputCls} value={name} dir="auto" onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Grad Project team" required />
        </Field>
        <Field label="Topic" hint="What this group is for. Agents read this to understand their job.">
          <input className={inputCls} value={topic} dir="auto" onChange={(e) => setTopic(e.target.value)}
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
                <label key={a.id} className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-battix-border bg-battix-bg2 px-3 py-2 text-sm transition-colors hover:border-battix-border2">
                  <input
                    type="checkbox"
                    checked={picked.includes(a.id)}
                    onChange={(e) =>
                      setPicked((p) => (e.target.checked ? [...p, a.id] : p.filter((x) => x !== a.id)))
                    }
                  />
                  <Avatar name={a.name} size={26} seed={a.id} online={isAgentOnline(a)} />
                  <span className="min-w-0 flex-1 truncate font-medium" dir="auto">{a.name}</span>
                  {a.title && <Badge>{a.title}</Badge>}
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
