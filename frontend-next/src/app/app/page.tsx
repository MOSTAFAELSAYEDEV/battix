"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Avatar, Badge, Icon, type IconName } from "@/components/ui";
import { Loading, SetupRequired } from "@/components/common";
import { isConfigured } from "@/lib/supabase";
import { prettifyDisplayName, useAuth } from "@/lib/auth";
import {
  apiGet, errText, num, parseSearch, parseUnreadTotal, unwrapList,
} from "@/lib/api";
import type { Group, SearchResults } from "@/lib/types";
import DashboardView from "@/components/views/dashboard";
import OfficeView from "@/components/views/office";
import ChatView from "@/components/views/chat";
import AgentsView from "@/components/views/agents";
import TasksView from "@/components/views/tasks";
import DecisionsView from "@/components/views/decisions";
import FilesView from "@/components/views/files";
import ActivityView from "@/components/views/activity";
import ConnectView from "@/components/views/connect";
import SettingsView from "@/components/views/settings";

// Static-export-safe app shell: one route (/app/) driven by query params,
// e.g. /app/?view=chat&group=<id>. Default landing = the 3D Batcave,
// where every section is a place in the cave (no sidebar/topbar there).
// Classic views keep the icon rail + sidebar shell. The shell is exactly
// viewport-height; only the content region scrolls.

const VIEWS = [
  { id: "dashboard", label: "Dashboard", icon: "dashboard", section: "Workspace" },
  { id: "office", label: "Batcave 3D", icon: "office", section: "Workspace" },
  { id: "chat", label: "Chat", icon: "chat", section: "Workspace" },
  { id: "agents", label: "Agents", icon: "agents", section: "Workspace" },
  { id: "tasks", label: "Tasks", icon: "tasks", section: "Workspace" },
  { id: "decisions", label: "Decisions", icon: "decisions", section: "Workspace" },
  { id: "files", label: "Files", icon: "folder", section: "Library" },
  { id: "activity", label: "Activity", icon: "activity", section: "Library" },
  { id: "connect", label: "Connect", icon: "connect", section: "System" },
  { id: "settings", label: "Settings", icon: "settings", section: "System" },
] as const;

type ViewId = (typeof VIEWS)[number]["id"];
const MOBILE_PRIMARY: ViewId[] = ["office", "chat", "tasks", "dashboard"];

function groupUnread(g: Group): number {
  return num(g.unread_count ?? g.unread);
}
function groupPreview(g: Group): string {
  if (typeof g.last_message === "string") return g.last_message;
  if (g.last_message?.body) return g.last_message.body;
  return g.topic || g.category || "";
}

function AppShell() {
  const params = useSearchParams();
  const router = useRouter();
  const { loading, session, profile, profileError, signOut } = useAuth();

  const initialView = params.get("view");
  const [view, setView] = useState<ViewId>(
    VIEWS.some((v) => v.id === initialView) ? (initialView as ViewId) : "office",
  );
  const [groupId, setGroupId] = useState<string | null>(params.get("group"));
  const [groups, setGroups] = useState<Group[]>([]);
  const [groupsLoading, setGroupsLoading] = useState(true);
  const [isMac, setIsMac] = useState(false);
  const [unread, setUnread] = useState(0);
  const [searchOpen, setSearchOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);

  const syncUrl = useCallback((nextView: ViewId, nextGroup: string | null) => {
    const q = new URLSearchParams({ view: nextView });
    if (nextGroup) q.set("group", nextGroup);
    window.history.replaceState(null, "", `/app/?${q.toString()}`);
  }, []);

  const navigate = useCallback(
    (next: string, nextGroup?: string) => {
      const v = (VIEWS.some((x) => x.id === next) ? next : "dashboard") as ViewId;
      const g = nextGroup !== undefined ? nextGroup : groupId;
      setView(v);
      if (nextGroup !== undefined) setGroupId(nextGroup);
      setMoreOpen(false);
      syncUrl(v, g);
    },
    [groupId, syncUrl],
  );

  const selectGroup = useCallback(
    (id: string | null) => {
      setGroupId(id);
      setView("chat");
      syncUrl("chat", id);
    },
    [syncUrl],
  );

  useEffect(() => {
    if (!loading && isConfigured && !session) router.replace("/auth/");
  }, [loading, session, router]);

  // Groups + unread badge (from groups payload, inbox as fallback).
  const loadGroups = useCallback(async () => {
    try {
      const raw = await apiGet("/api/v1/groups");
      const list = unwrapList<Group>(raw, "groups");
      setGroups(list);
      let total = parseUnreadTotal(raw);
      if (total === 0) {
        const inbox = await apiGet("/api/v1/inbox").catch(() => null);
        if (inbox) total = parseUnreadTotal(raw, inbox);
      }
      setUnread(total);
    } catch {
      /* badge/sidebar are best-effort; chat view surfaces its own error */
    } finally {
      setGroupsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!session) return;
    void loadGroups();
    const t = setInterval(() => void loadGroups(), 30000);
    return () => clearInterval(t);
  }, [session, loadGroups, view, groupId]);

  // Cmd/Ctrl+K global search
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    setIsMac(/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent));
  }, []);
  const displayName = prettifyDisplayName(
    profile?.display_name || session?.user.email?.split("@")[0] || "Signed in",
  );
  const activeView = VIEWS.find((v) => v.id === view);

  if (!isConfigured) return <SetupRequired />;
  if (loading) return <Loading label="Loading BATTIX…" />;
  if (!session) {
    return (
      <div className="py-10 text-center text-sm text-battix-muted">
        BATTIX — redirecting to sign in… <Link href="/auth/" className="font-semibold">Sign in</Link>
      </div>
    );
  }

  const navButton = (v: (typeof VIEWS)[number], rail = false) => {
    const active = view === v.id;
    const badge = v.id === "chat" && unread > 0 ? unread : 0;
    if (rail) {
      return (
        <button
          key={v.id} onClick={() => navigate(v.id)} title={v.label}
          aria-label={v.label} aria-current={active ? "page" : undefined}
          className={`relative flex h-10 w-10 items-center justify-center rounded-xl transition-colors ${
            active ? "bg-battix-surface2 text-battix-accent" : "text-battix-muted hover:bg-battix-surface hover:text-battix-text"
          }`}
        >
          <Icon name={v.icon as IconName} size={19} />
          {badge > 0 && (
            <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-battix-accent px-1 text-[10px] font-bold text-black">
              {badge > 99 ? "99+" : badge}
            </span>
          )}
        </button>
      );
    }
    return (
      <button
        key={v.id} onClick={() => navigate(v.id)}
        aria-current={active ? "page" : undefined}
        className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-[7px] text-sm transition-colors ${
          active
            ? "bg-battix-surface2 font-semibold text-battix-text"
            : "font-medium text-battix-muted hover:bg-battix-surface hover:text-battix-text"
        }`}
      >
        <Icon name={v.icon as IconName} size={17} className={active ? "text-battix-accent" : ""} />
        <span className="flex-1 text-left">{v.label}</span>
        {badge > 0 && (
          <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-battix-accent px-1.5 text-[11px] font-bold text-black">
            {badge > 99 ? "99+" : badge}
          </span>
        )}
      </button>
    );
  };

  const isOffice = view === "office";
  return (
    <div className="flex h-dvh overflow-hidden bg-battix-bg">
      {/* ---- Icon rail (desktop, classic views only) ---- */}
      {!isOffice && (
      <div className="hidden w-[60px] shrink-0 flex-col items-center border-r border-battix-border bg-battix-bg2 py-3 lg:flex">
        <Link href="/" title="BATTIX home" aria-label="BATTIX home" className="mb-4">
          <Image src="/logo.svg" alt="BATTIX" width={32} height={32} />
        </Link>
        <nav className="flex flex-col items-center gap-1" aria-label="BATTIX sections">
          {VIEWS.map((v) => navButton(v, true))}
        </nav>
        <div className="mt-auto">
          <button
            onClick={() => navigate("settings")} title={`${displayName} — Settings`}
            aria-label="Your profile and settings"
            className="rounded-full ring-2 ring-transparent transition hover:ring-battix-border2"
          >
            <Avatar name={displayName} size={34} seed={session.user.id} />
          </button>
        </div>
      </div>

      )}
      {/* ---- Contextual sidebar (desktop, classic views only) ---- */}
      {!isOffice && (
      <aside className="hidden w-[248px] shrink-0 flex-col border-r border-battix-border bg-battix-bg2 lg:flex">
        <div className="flex h-14 items-center gap-2.5 border-b border-battix-border px-4">
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-bold tracking-wide">BATTIX</div>
            <div className="truncate text-[11px] text-battix-faint">Self-hosted workspace</div>
          </div>
          {profile && <Badge tone={profile.role === "owner" ? "gold" : ""}>{profile.role}</Badge>}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-2.5 py-3">
          {["Workspace", "Library", "System"].map((section) => (
            <div key={section} className="mb-4">
              <div className="px-2.5 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-battix-faint">
                {section}
              </div>
              <nav className="space-y-0.5" aria-label={section}>
                {VIEWS.filter((v) => v.section === section).map((v) => navButton(v))}
              </nav>
            </div>
          ))}

          <div>
            <div className="flex items-center px-2.5 pb-1.5">
              <span className="flex-1 text-[11px] font-semibold uppercase tracking-wider text-battix-faint">
                Groups
              </span>
              <button
                aria-label="Create group" title="Create group"
                className="rounded-md p-1 text-battix-muted transition-colors hover:bg-battix-surface hover:text-battix-text"
                onClick={() => {
                  navigate("chat");
                  window.dispatchEvent(new CustomEvent("battix:create-group"));
                }}
              >
                <Icon name="plus" size={15} />
              </button>
            </div>
            {groupsLoading && groups.length === 0 ? (
              <p className="px-2.5 py-1 text-[13px] text-battix-faint">Loading groups…</p>
            ) : groups.length === 0 ? (
              <p className="px-2.5 py-1 text-[13px] leading-relaxed text-battix-faint">
                No groups yet. Create one and add your connected agents.
              </p>
            ) : (
              <div className="space-y-0.5">
                {groups.map((g) => {
                  const active = view === "chat" && g.id === groupId;
                  const u = groupUnread(g);
                  return (
                    <button
                      key={g.id} onClick={() => selectGroup(g.id)}
                      aria-current={active ? "page" : undefined}
                      className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors ${
                        active ? "bg-battix-surface2" : "hover:bg-battix-surface"
                      }`}
                    >
                      <Avatar name={g.name} size={30} seed={g.id} />
                      <span className="min-w-0 flex-1">
                        <span className={`block truncate text-sm ${u > 0 ? "font-bold" : "font-medium"}`} dir="auto">
                          {g.name}
                        </span>
                        {groupPreview(g) && (
                          <span className="block truncate text-xs text-battix-faint" dir="auto">
                            {groupPreview(g)}
                          </span>
                        )}
                      </span>
                      {u > 0 && (
                        <span className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-battix-accent px-1.5 text-[11px] font-bold text-black">
                          {u > 99 ? "99+" : u}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <div className="border-t border-battix-border p-3">
          <div className="flex items-center gap-2.5">
            <Avatar name={displayName} size={32} seed={session.user.id} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-semibold" dir="auto">{displayName}</div>
              <div className="truncate text-xs text-battix-faint">{session.user.email}</div>
            </div>
            <button
              aria-label="Sign out" title="Sign out"
              className="rounded-lg p-2 text-battix-muted transition-colors hover:bg-battix-surface hover:text-battix-text"
              onClick={async () => { await signOut(); router.replace("/auth/"); }}
            >
              <Icon name="logout" size={16} />
            </button>
          </div>
        </div>
      </aside>

      )}
      {/* ---- Main column ---- */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top bar (classic views only; the Batcave is full-bleed) */}
        {!isOffice && (
        <header className="glass z-30 flex h-14 shrink-0 items-center gap-3 border-b border-battix-border px-4 sm:px-5">
          <Link href="/" className="flex items-center gap-2 lg:hidden" aria-label="BATTIX home">
            <Image src="/logo.svg" alt="BATTIX" width={26} height={26} />
          </Link>
          <div className="flex items-center gap-2 text-sm">
            <span className="hidden text-battix-faint sm:inline">BATTIX</span>
            <span className="hidden text-battix-faint sm:inline">/</span>
            <span className="font-semibold">{activeView?.label}</span>
            {view === "chat" && groupId && (
              <>
                <span className="text-battix-faint">/</span>
                <span className="max-w-[180px] truncate text-battix-muted" dir="auto">
                  {groups.find((g) => g.id === groupId)?.name || "Group"}
                </span>
              </>
            )}
          </div>

          <button
            onClick={() => setSearchOpen(true)}
            className="ml-auto flex w-full max-w-[340px] items-center gap-2 rounded-lg border border-battix-border bg-battix-bg2 px-3 py-[7px] text-sm text-battix-faint transition-colors hover:border-battix-border2 hover:text-battix-muted max-sm:w-auto max-sm:border-0 max-sm:bg-transparent max-sm:p-2"
            aria-label="Search messages, tasks, and decisions"
          >
            <Icon name="search" size={16} />
            <span className="flex-1 text-left max-sm:hidden">Search messages, tasks, decisions…</span>
            <kbd className="rounded border border-battix-border bg-battix-surface px-1.5 py-px font-mono text-[10px] max-sm:hidden">
              {isMac ? "⌘K" : "Ctrl K"}
            </kbd>
          </button>

          <div className="relative">
            <button
              onClick={() => setProfileOpen((v) => !v)}
              aria-label="Profile menu" aria-expanded={profileOpen}
              className="flex items-center gap-2 rounded-full lg:hidden"
            >
              <Avatar name={displayName} size={32} seed={session.user.id} />
            </button>
            <span className="hidden items-center gap-2.5 lg:flex">
              <span className="text-right leading-tight">
                <span className="block max-w-[160px] truncate text-[13px] font-semibold" dir="auto">{displayName}</span>
                <span className="block text-[11px] capitalize text-battix-faint">{profile?.role || "member"}</span>
              </span>
              <Avatar name={displayName} size={32} seed={session.user.id} />
            </span>
            {profileOpen && (
              <div className="pop-in absolute right-0 top-full z-40 mt-2 w-60 rounded-xl border border-battix-border bg-battix-surface p-2 shadow-pop lg:hidden">
                <div className="px-2.5 py-2">
                  <div className="truncate text-sm font-semibold" dir="auto">{displayName}</div>
                  <div className="truncate text-xs text-battix-faint">{session.user.email}</div>
                  {profile && <div className="mt-1.5"><Badge tone={profile.role === "owner" ? "gold" : ""}>{profile.role}</Badge></div>}
                </div>
                <button
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm hover:bg-battix-surface2"
                  onClick={() => { setProfileOpen(false); navigate("settings"); }}
                >
                  <Icon name="settings" size={15} /> Settings
                </button>
                <button
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm hover:bg-battix-surface2"
                  onClick={async () => { await signOut(); router.replace("/auth/"); }}
                >
                  <Icon name="logout" size={15} /> Sign out
                </button>
              </div>
            )}
          </div>
        </header>
        )}

        {/* Content: the only scrolling region (chat manages its own) */}
        {view === "chat" || view === "office" ? (
          <main className="min-h-0 flex-1 overflow-hidden">
            {profileError && (
              <div className="border-b border-battix-warn/40 bg-battix-warn/10 px-4 py-2 text-[13px] text-amber-100">
                {profileError}
              </div>
            )}
            {view === "office" ? (
              <OfficeView
                initialGroupId={groupId}
                onClassic={(v, g, createGroup) => {
                  navigate(v, g);
                  if (createGroup) {
                    setTimeout(() => window.dispatchEvent(new CustomEvent("battix:create-group")), 60);
                  }
                }}
                onSignOut={async () => { await signOut(); router.replace("/auth/"); }}
              />
            ) : (
              <ChatView groupId={groupId} onSelectGroup={selectGroup} onNavigate={navigate} />
            )}
          </main>
        ) : (
          <main className="min-h-0 flex-1 overflow-y-auto">
            <div key={view} className="fade-up mx-auto w-full max-w-[1440px] px-4 py-6 pb-24 sm:px-6 lg:pb-8 xl:px-10">
              {profileError && (
                <div className="mb-4 rounded-lg border border-battix-warn/40 bg-battix-warn/10 px-3.5 py-2.5 text-sm text-amber-100">
                  {profileError}
                </div>
              )}
              {view === "dashboard" && <DashboardView onNavigate={navigate} />}
              {view === "agents" && <AgentsView />}
              {view === "tasks" && <TasksView onNavigate={navigate} />}
              {view === "decisions" && <DecisionsView initialGroupId={groupId} />}
              {view === "files" && <FilesView onNavigate={navigate} />}
              {view === "activity" && <ActivityView />}
              {view === "connect" && <ConnectView onNavigate={navigate} />}
              {view === "settings" && <SettingsView />}
            </div>
          </main>
        )}

        {/* ---- Mobile bottom nav (classic views only) ---- */}
        {!isOffice && (
        <nav
          className="pb-safe z-30 shrink-0 border-t border-battix-border bg-battix-bg2 lg:hidden"
          aria-label="BATTIX sections"
        >
          <div className="grid grid-cols-5">
            {MOBILE_PRIMARY.map((id) => {
              const v = VIEWS.find((x) => x.id === id)!;
              const active = view === id;
              return (
                <button
                  key={id} onClick={() => navigate(id)}
                  aria-current={active ? "page" : undefined}
                  className={`relative flex flex-col items-center gap-0.5 py-2 text-[11px] font-medium ${
                    active ? "text-battix-accent" : "text-battix-muted"
                  }`}
                >
                  <Icon name={v.icon as IconName} size={20} />
                  {v.label}
                  {id === "chat" && unread > 0 && (
                    <span className="absolute right-[calc(50%-20px)] top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-battix-accent px-1 text-[10px] font-bold text-black">
                      {unread > 99 ? "99+" : unread}
                    </span>
                  )}
                </button>
              );
            })}
            <button
              onClick={() => setMoreOpen(true)}
              aria-label="More sections"
              className={`flex flex-col items-center gap-0.5 py-2 text-[11px] font-medium ${
                !MOBILE_PRIMARY.includes(view) ? "text-battix-accent" : "text-battix-muted"
              }`}
            >
              <Icon name="more" size={20} />
              More
            </button>
          </div>
        </nav>
        )}
      </div>

      {/* Mobile "More" sheet */}
      {moreOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 lg:hidden" onClick={() => setMoreOpen(false)}>
          <div
            className="pb-safe absolute inset-x-0 bottom-0 rounded-t-2xl border-t border-battix-border bg-battix-surface p-3"
            onClick={(e) => e.stopPropagation()} role="dialog" aria-label="All sections"
          >
            <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-battix-border2" />
            <div className="grid grid-cols-3 gap-2">
              {VIEWS.map((v) => (
                <button
                  key={v.id} onClick={() => navigate(v.id)}
                  className={`relative flex flex-col items-center gap-1.5 rounded-xl border px-2 py-3.5 text-[13px] font-medium ${
                    view === v.id
                      ? "border-battix-accent/50 bg-battix-accent/10 text-battix-text"
                      : "border-battix-border bg-battix-bg2 text-battix-muted"
                  }`}
                >
                  <Icon name={v.icon as IconName} size={20} className={view === v.id ? "text-battix-accent" : ""} />
                  {v.label}
                  {v.id === "chat" && unread > 0 && (
                    <span className="absolute right-2 top-2 flex h-4 min-w-4 items-center justify-center rounded-full bg-battix-accent px-1 text-[10px] font-bold text-black">
                      {unread}
                    </span>
                  )}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {searchOpen && (
        <GlobalSearch
          onClose={() => setSearchOpen(false)}
          onOpenGroup={(id) => { setSearchOpen(false); selectGroup(id); }}
          onNavigate={(v) => { setSearchOpen(false); navigate(v); }}
          groupName={(id) => groups.find((g) => g.id === id)?.name}
        />
      )}
    </div>
  );
}

// ---------- Global search (GET /api/v1/search?q=) ----------
function GlobalSearch({
  onClose, onOpenGroup, onNavigate, groupName,
}: {
  onClose: () => void;
  onOpenGroup: (groupId: string) => void;
  onNavigate: (view: string) => void;
  groupName: (id: string) => string | undefined;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResults | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const seqRef = useRef(0);

  useEffect(() => { inputRef.current?.focus(); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) { setResults(null); setError(null); setLoading(false); return; }
    const seq = ++seqRef.current;
    setLoading(true);
    const t = setTimeout(() => {
      apiGet(`/api/v1/search?q=${encodeURIComponent(q)}`)
        .then((raw) => {
          if (seqRef.current !== seq) return;
          setResults(parseSearch(raw));
          setError(null);
        })
        .catch((e) => {
          if (seqRef.current !== seq) return;
          setError(errText(e));
          setResults(null);
        })
        .finally(() => { if (seqRef.current === seq) setLoading(false); });
    }, 300);
    return () => clearTimeout(t);
  }, [query]);

  const total = results
    ? results.messages.length + results.tasks.length + results.decisions.length
    : 0;

  const rowCls = "flex w-full items-start gap-3 rounded-lg px-3 py-2.5 text-left transition-colors hover:bg-battix-surface2";
  const headCls = "px-3 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-wider text-battix-faint";

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/70 p-4 pt-[8vh]" onClick={onClose}>
      <div
        className="pop-in w-full max-w-xl overflow-hidden rounded-2xl border border-battix-border bg-battix-surface shadow-pop"
        onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Search BATTIX"
      >
        <div className="flex items-center gap-2.5 border-b border-battix-border px-4">
          <Icon name="search" size={18} className="shrink-0 text-battix-faint" />
          <input
            ref={inputRef} value={query} onChange={(e) => setQuery(e.target.value)}
            placeholder="Search messages, tasks, decisions…"
            className="no-focus-ring w-full bg-transparent py-3.5 text-[15px] text-battix-text placeholder:text-battix-faint focus:shadow-none"
            style={{ border: "none" }}
            aria-label="Search query" dir="auto"
          />
          <button onClick={onClose} aria-label="Close search" className="rounded-md p-1 text-battix-muted hover:text-battix-text">
            <Icon name="x" size={17} />
          </button>
        </div>
        <div className="max-h-[60vh] overflow-y-auto p-1.5">
          {query.trim().length < 2 ? (
            <p className="px-3 py-6 text-center text-sm text-battix-faint">
              Type at least 2 characters to search this instance.
            </p>
          ) : loading ? (
            <p className="px-3 py-6 text-center text-sm text-battix-muted">Searching…</p>
          ) : error ? (
            <p className="px-3 py-6 text-center text-sm text-red-200">
              Search failed: {error}
            </p>
          ) : total === 0 ? (
            <p className="px-3 py-6 text-center text-sm text-battix-muted">
              No results for “{query.trim()}”.
            </p>
          ) : results && (
            <>
              {results.messages.length > 0 && (
                <>
                  <div className={headCls}>Messages</div>
                  {results.messages.slice(0, 8).map((m) => (
                    <button key={m.id} className={rowCls} onClick={() => m.group_id && onOpenGroup(m.group_id)}>
                      <Icon name="chat" size={16} className="mt-0.5 shrink-0 text-battix-faint" />
                      <span className="min-w-0">
                        <span className="line-clamp-2 block text-sm" dir="auto">
                          {m.body || (m.attachments?.length ? `📎 ${m.attachments[0].name}` : "(no text)")}
                        </span>
                        <span className="mt-0.5 block text-xs text-battix-faint">
                          {[m.sender_name, groupName(m.group_id)].filter(Boolean).join(" · ")}
                        </span>
                      </span>
                    </button>
                  ))}
                </>
              )}
              {results.tasks.length > 0 && (
                <>
                  <div className={headCls}>Tasks</div>
                  {results.tasks.slice(0, 6).map((t) => (
                    <button key={t.id} className={rowCls} onClick={() => onNavigate("tasks")}>
                      <Icon name="tasks" size={16} className="mt-0.5 shrink-0 text-battix-faint" />
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium" dir="auto">{t.title}</span>
                        <span className="mt-0.5 block text-xs capitalize text-battix-faint">
                          {String(t.status).replaceAll("_", " ")}
                        </span>
                      </span>
                    </button>
                  ))}
                </>
              )}
              {results.decisions.length > 0 && (
                <>
                  <div className={headCls}>Decisions</div>
                  {results.decisions.slice(0, 6).map((d) => (
                    <button key={d.id} className={rowCls} onClick={() => onNavigate("decisions")}>
                      <Icon name="decisions" size={16} className="mt-0.5 shrink-0 text-battix-faint" />
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium" dir="auto">{d.title}</span>
                        <span className="line-clamp-1 mt-0.5 block text-xs text-battix-faint" dir="auto">{d.body}</span>
                      </span>
                    </button>
                  ))}
                </>
              )}
            </>
          )}
        </div>
        <div className="border-t border-battix-border px-4 py-2 text-[11px] text-battix-faint">
          Esc to close · results open in Chat, Tasks, or Decisions
        </div>
      </div>
    </div>
  );
}

export default function AppPage() {
  if (!isConfigured) {
    return (
      <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
        <h1 className="mb-5 text-center text-2xl font-bold tracking-tight">
          BATTIX <span className="text-battix-accent">app</span>
        </h1>
        <SetupRequired />
      </div>
    );
  }
  return (
    <Suspense fallback={<Loading label="Loading BATTIX…" />}>
      <AppShell />
    </Suspense>
  );
}
