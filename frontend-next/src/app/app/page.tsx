"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Badge, Button, Icon, Notice } from "@/components/ui";
import { Loading, SetupRequired } from "@/components/common";
import { isConfigured } from "@/lib/supabase";
import { useAuth } from "@/lib/auth";
import ChatView from "@/components/views/chat";
import AgentsView from "@/components/views/agents";
import TasksView from "@/components/views/tasks";
import DecisionsView from "@/components/views/decisions";
import ConnectView from "@/components/views/connect";
import SettingsView from "@/components/views/settings";

// Static-export-safe app shell: one route (/app/) driven by query params,
// e.g. /app/?view=chat&group=<id>. No dynamic [id] routes, so the whole
// app ships as plain files (Cloudflare Pages).

const VIEWS = [
  { id: "chat", label: "Chat", icon: "chat" },
  { id: "agents", label: "Agents", icon: "agents" },
  { id: "tasks", label: "Tasks", icon: "tasks" },
  { id: "decisions", label: "Decisions", icon: "reviews" },
  { id: "connect", label: "Connect", icon: "workflows" },
  { id: "settings", label: "Settings", icon: "settings" },
] as const;

type ViewId = (typeof VIEWS)[number]["id"];

function AppShell() {
  const params = useSearchParams();
  const router = useRouter();
  const { loading, session, profile, profileError, signOut } = useAuth();

  const initialView = params.get("view");
  const [view, setView] = useState<ViewId>(
    VIEWS.some((v) => v.id === initialView) ? (initialView as ViewId) : "chat",
  );
  const [groupId, setGroupId] = useState<string | null>(params.get("group"));

  const syncUrl = useCallback((nextView: ViewId, nextGroup: string | null) => {
    const q = new URLSearchParams({ view: nextView });
    if (nextGroup) q.set("group", nextGroup);
    window.history.replaceState(null, "", `/app/?${q.toString()}`);
  }, []);

  const navigate = useCallback(
    (next: string) => {
      const v = (VIEWS.some((x) => x.id === next) ? next : "chat") as ViewId;
      setView(v);
      syncUrl(v, groupId);
    },
    [groupId, syncUrl],
  );

  const selectGroup = useCallback(
    (id: string | null) => {
      setGroupId(id);
      syncUrl(view, id);
    },
    [view, syncUrl],
  );

  useEffect(() => {
    if (!loading && isConfigured && !session) router.replace("/auth/");
  }, [loading, session, router]);

  if (!isConfigured) return <SetupRequired />;
  if (loading) return <Loading label="Loading BATTIX…" />;
  if (!session) {
    return (
      <div className="py-10 text-center text-sm text-battix-muted">
        BATTIX — redirecting to sign in…{" "}
        <Link href="/auth/" className="font-bold">Sign in</Link>
      </div>
    );
  }

  return (
    <div className="grid gap-5 lg:grid-cols-[220px_1fr]">
      <aside className="glass spotlight h-fit rounded-2xl border border-battix-border p-3 lg:sticky lg:top-[76px]">
        <div className="px-2 pb-3">
          <div className="truncate font-extrabold">
            {profile?.display_name || session.user.email || "Signed in"}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            {profile && <Badge tone={profile.role === "owner" ? "gold" : ""}>{profile.role}</Badge>}
            <span className="truncate text-xs text-battix-muted">{session.user.email}</span>
          </div>
        </div>
        <nav className="flex gap-1 overflow-x-auto lg:flex-col" aria-label="BATTIX sections">
          {VIEWS.map((v) => (
            <button
              key={v.id}
              onClick={() => navigate(v.id)}
              aria-current={view === v.id ? "page" : undefined}
              className={`dock-item flex shrink-0 items-center gap-2.5 rounded-xl px-3 py-2.5 text-sm font-semibold ${
                view === v.id
                  ? "bg-battix-accent/15 text-battix-accent ring-1 ring-battix-accent/50"
                  : "text-battix-muted hover:bg-battix-bg2 hover:text-battix-text"
              }`}
            >
              <Icon name={v.icon} size={18} /> {v.label}
            </button>
          ))}
        </nav>
        <div className="mt-3 border-t border-battix-border px-2 pt-3">
          <Button
            variant="ghost"
            size="sm"
            onClick={async () => { await signOut(); router.replace("/auth/"); }}
          >
            <Icon name="logout" size={14} /> Sign out
          </Button>
          <p className="mt-2 text-[11px] leading-relaxed text-battix-muted">
            Self-hosted instance · your Supabase project · no file storage
          </p>
        </div>
      </aside>

      <section key={view} className="fade-up min-w-0">
        {profileError && <Notice>{profileError}</Notice>}
        {view === "chat" && (
          <ChatView groupId={groupId} onSelectGroup={selectGroup} onNavigate={navigate} />
        )}
        {view === "agents" && <AgentsView />}
        {view === "tasks" && <TasksView onNavigate={navigate} />}
        {view === "decisions" && <DecisionsView initialGroupId={groupId} />}
        {view === "connect" && <ConnectView onNavigate={navigate} />}
        {view === "settings" && <SettingsView />}
      </section>
    </div>
  );
}

export default function AppPage() {
  if (!isConfigured) {
    return (
      <div className="py-6">
        <h1 className="mb-5 text-center text-2xl font-extrabold tracking-tight">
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
