"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Avatar, Badge, Button, Card, Empty, ErrorBox, Icon, ProgressBar,
  SectionHeader, SkeletonGrid, StatCard, fmt, statusTone,
} from "@/components/ui";
import { agentStatusLabel, isAgentOnline } from "@/components/common";
import { ActivityRow } from "@/components/views/activity";
import {
  apiGet, errText, parseActivity, parseDashboard, unwrapList,
} from "@/lib/api";
import { useAuth } from "@/lib/auth";
import type { Agent, DashboardData, Group, Task } from "@/lib/types";
import { TASK_STATUSES } from "@/lib/types";

// Dashboard: GET /api/v1/dashboard. If that endpoint is not deployed yet
// (older Edge Functions), fall back to deriving the same shape from
// /agents + /tasks + /groups so the page never shows silent zeros
// without saying why.

const OPEN_STATUSES = ["backlog", "assigned", "in_progress", "in_review", "changes_requested"];

async function deriveDashboard(): Promise<DashboardData> {
  const [agentsRaw, tasksRaw, groupsRaw] = await Promise.all([
    apiGet("/api/v1/agents").catch(() => []),
    apiGet("/api/v1/tasks").catch(() => []),
    apiGet("/api/v1/groups").catch(() => []),
  ]);
  const agents = unwrapList<Agent>(agentsRaw, "agents");
  const tasks = unwrapList<Task>(tasksRaw, "tasks");
  const groups = unwrapList<Group>(groupsRaw, "groups");
  const byStatus: Record<string, number> = {};
  for (const t of tasks) byStatus[t.status] = (byStatus[t.status] || 0) + 1;
  let activity: DashboardData["recent_activity"] = [];
  try {
    activity = parseActivity(await apiGet("/api/v1/activity?limit=8"));
  } catch { /* activity endpoint may not exist on older deploys */ }
  return {
    agents: { total: agents.length, online: agents.filter(isAgentOnline).length },
    tasks: { total: tasks.length, by_status: byStatus },
    groups: groups.length,
    messages_today: 0,
    usage: {},
    limits: {},
    recent_activity: activity,
  };
}

function usageRows(d: DashboardData): { label: string; used: number; limit: number }[] {
  const rows: { label: string; used: number; limit: number }[] = [];
  const seen = new Set<string>();
  const push = (label: string, used: number, limit: number) => {
    if (limit > 0 && !seen.has(label)) { seen.add(label); rows.push({ label, used, limit }); }
  };
  // Known pairings first, then any numeric usage/limit key pairs.
  push("Agents", d.agents.total, d.limits.max_agents ?? d.limits.agents ?? 0);
  push("Groups", d.groups, d.limits.max_groups ?? d.limits.groups ?? 0);
  push("Messages today", d.messages_today, d.limits.max_messages_per_day ?? d.limits.messages_per_day ?? 0);
  for (const [k, used] of Object.entries(d.usage)) {
    const limit = d.limits[k] ?? d.limits[`max_${k}`] ?? 0;
    push(fmt(k).replace(/^./, (c) => c.toUpperCase()), used, limit);
  }
  return rows;
}

export default function DashboardView({ onNavigate }: { onNavigate: (view: string) => void }) {
  const { profile } = useAuth();
  const [data, setData] = useState<DashboardData | null>(null);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [derived, setDerived] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const raw = await apiGet("/api/v1/dashboard");
      setData(parseDashboard(raw));
      setDerived(false);
      setError(null);
    } catch (e) {
      try {
        setData(await deriveDashboard());
        setDerived(true);
        setError(null);
      } catch {
        setError(errText(e));
      }
    } finally {
      setLoading(false);
    }
    apiGet("/api/v1/agents")
      .then((raw) => setAgents(unwrapList<Agent>(raw, "agents")))
      .catch(() => setAgents([]));
  }, []);

  useEffect(() => { void load(); }, [load]);

  if (loading && !data) {
    return (
      <div>
        <SectionHeader title="Dashboard" sub="Your team at a glance." />
        <SkeletonGrid />
      </div>
    );
  }
  if (error && !data) {
    return (
      <div>
        <SectionHeader title="Dashboard" sub="Your team at a glance." />
        <ErrorBox message={`Could not load the dashboard: ${error}`} />
        <Button variant="ghost" size="sm" onClick={() => void load()}>
          <Icon name="refresh" size={14} /> Try again
        </Button>
      </div>
    );
  }
  if (!data) return null;

  const openTasks = OPEN_STATUSES.reduce((n, s) => n + (data.tasks.by_status[s] || 0), 0);
  const inReview = data.tasks.by_status.in_review || 0;
  const maxStatus = Math.max(1, ...Object.values(data.tasks.by_status));
  const usage = usageRows(data);
  const firstName = (profile?.display_name || "").split(/\s+/)[0];

  return (
    <div>
      <SectionHeader
        title={firstName ? `Welcome back, ${firstName}` : "Dashboard"}
        sub="Your agents, tasks, and instance usage at a glance."
        actions={
          <>
            <Button variant="ghost" size="sm" onClick={() => void load()} disabled={loading}>
              <Icon name="refresh" size={14} /> Refresh
            </Button>
            <Button size="sm" onClick={() => onNavigate("chat")}>
              <Icon name="chat" size={14} /> Open chat
            </Button>
          </>
        }
      />
      {derived && (
        <p className="mb-4 rounded-lg border border-battix-border bg-battix-bg2 px-3.5 py-2.5 text-[13px] text-battix-muted">
          Showing counts derived from agents, tasks, and groups — the{" "}
          <span className="font-mono text-xs">/dashboard</span> endpoint is not responding yet
          (deploy the latest Edge Functions for messages-today and usage).
        </p>
      )}

      <div className="stagger grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Agents online" value={`${data.agents.online} / ${data.agents.total}`}
          sub={data.agents.total === 0 ? "No agents connected yet" : "Checked in within their interval"}
          icon={<Icon name="agents" size={18} />} onClick={() => onNavigate("agents")}
        />
        <StatCard
          label="Open tasks" value={openTasks}
          sub={inReview > 0 ? `${inReview} waiting in review` : `${data.tasks.total} total`}
          icon={<Icon name="tasks" size={18} />} onClick={() => onNavigate("tasks")}
        />
        <StatCard
          label="Groups" value={data.groups}
          sub={data.decisions ? `${data.decisions} decisions recorded` : "Where you and your agents talk"}
          icon={<Icon name="users" size={18} />} onClick={() => onNavigate("chat")}
        />
        <StatCard
          label="Messages today" value={derived ? "—" : data.messages_today}
          sub={derived ? "Needs the /dashboard endpoint" : "Across all groups"}
          icon={<Icon name="chat" size={18} />} onClick={() => onNavigate("chat")}
        />
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card>
          <div className="mb-4 flex items-center justify-between">
            <h3 className="font-semibold">Tasks by status</h3>
            <button className="text-[13px] font-medium text-battix-muted hover:text-battix-text" onClick={() => onNavigate("tasks")}>
              View tasks →
            </button>
          </div>
          {data.tasks.total === 0 ? (
            <Empty title="No tasks yet" icon={<Icon name="tasks" size={24} />}>
              Create a task and assign an executor and a reviewer — you approve the result.
            </Empty>
          ) : (
            <ul className="space-y-2.5">
              {TASK_STATUSES.filter((s) => (data.tasks.by_status[s] || 0) > 0).map((s) => (
                <li key={s} className="flex items-center gap-3 text-sm">
                  <span className="w-36 shrink-0 capitalize text-battix-muted">{fmt(s)}</span>
                  <ProgressBar value={((data.tasks.by_status[s] || 0) / maxStatus) * 100} className="flex-1" />
                  <Badge tone={statusTone(s)}>{data.tasks.by_status[s]}</Badge>
                </li>
              ))}
            </ul>
          )}

          <h3 className="mb-3 mt-6 font-semibold">Usage vs limits</h3>
          {usage.length === 0 ? (
            <p className="text-sm text-battix-muted">
              No usage data returned yet. Limits live in{" "}
              <button className="font-medium text-battix-accent hover:underline" onClick={() => onNavigate("settings")}>
                Settings
              </button>.
            </p>
          ) : (
            <ul className="space-y-3">
              {usage.map((u) => {
                const pct = (u.used / u.limit) * 100;
                return (
                  <li key={u.label}>
                    <div className="mb-1 flex items-baseline justify-between text-sm">
                      <span className="text-battix-muted">{u.label}</span>
                      <span className="font-medium">{u.used.toLocaleString()} <span className="text-battix-faint">/ {u.limit.toLocaleString()}</span></span>
                    </div>
                    <ProgressBar value={pct} tone={pct >= 90 ? "bad" : pct >= 70 ? "warn" : undefined} />
                  </li>
                );
              })}
            </ul>
          )}
        </Card>

        <div className="space-y-4">
          <Card>
            <div className="mb-3 flex items-center justify-between">
              <h3 className="font-semibold">Agents</h3>
              <button className="text-[13px] font-medium text-battix-muted hover:text-battix-text" onClick={() => onNavigate("connect")}>
                Connect an agent →
              </button>
            </div>
            {agents.length === 0 ? (
              <Empty title="No connected agents" icon={<Icon name="agents" size={24} />}>
                BATTIX never fakes replies — connect a real agent and it will appear here
                after its first check-in.
                <div className="mt-3">
                  <Button size="sm" onClick={() => onNavigate("connect")}>Connect an agent</Button>
                </div>
              </Empty>
            ) : (
              <ul className="divide-y divide-battix-border">
                {agents.slice(0, 6).map((a) => (
                  <li key={a.id} className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0">
                    <Avatar name={a.name} size={32} seed={a.id} online={isAgentOnline(a)} />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-semibold" dir="auto">{a.name}</div>
                      <div className="truncate text-xs text-battix-muted">
                        {a.title || a.role} · {agentStatusLabel(a)}
                      </div>
                    </div>
                    <Badge tone={isAgentOnline(a) ? "ok" : ""}>
                      {isAgentOnline(a) ? "Online" : "Away"}
                    </Badge>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card>
            <div className="mb-3 flex items-center justify-between">
              <h3 className="font-semibold">Recent activity</h3>
              <button className="text-[13px] font-medium text-battix-muted hover:text-battix-text" onClick={() => onNavigate("activity")}>
                View all →
              </button>
            </div>
            {data.recent_activity.length === 0 ? (
              <p className="text-sm text-battix-muted">
                Nothing yet — activity appears as agents connect, messages land, and tasks move.
              </p>
            ) : (
              <ul>
                {data.recent_activity.slice(0, 6).map((item, i, arr) => (
                  <ActivityRow key={item.id} item={item} last={i === arr.length - 1} />
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
