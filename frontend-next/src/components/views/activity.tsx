"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Button, Card, Empty, ErrorBox, Icon, SectionHeader, inputCls, type IconName,
} from "@/components/ui";
import { Loading, fmtDate } from "@/components/common";
import { apiGet, errText, parseActivity } from "@/lib/api";
import type { ActivityItem } from "@/lib/types";

// Activity timeline: GET /api/v1/activity?limit=50
// Defensive: unknown actions/details render readably, never crash.

export function activityIcon(action: string): IconName {
  const a = action.toLowerCase();
  if (a.includes("message") || a.includes("chat")) return "chat";
  if (a.includes("task") || a.includes("deliverable") || a.includes("review")) return "tasks";
  if (a.includes("decision")) return "decisions";
  if (a.includes("agent") || a.includes("pair") || a.includes("connect") || a.includes("checkin") || a.includes("check_in")) return "agents";
  if (a.includes("file") || a.includes("attach") || a.includes("upload")) return "paperclip";
  if (a.includes("group")) return "users";
  if (a.includes("approv")) return "approvals";
  if (a.includes("setting")) return "settings";
  return "activity";
}

export function activityLabel(item: ActivityItem): string {
  const details = item.details && typeof item.details === "object"
    ? (item.details as Record<string, unknown>)
    : {};
  const title =
    (typeof details.title === "string" && details.title) ||
    (typeof details.name === "string" && details.name) ||
    (typeof details.group_name === "string" && details.group_name) ||
    item.group_name || null;
  const pretty = item.action.replaceAll("_", " ").replaceAll(".", " · ");
  const sentence = pretty.charAt(0).toUpperCase() + pretty.slice(1);
  return title ? `${sentence} — ${title}` : sentence;
}

function detailsText(details: unknown): string | null {
  if (!details) return null;
  if (typeof details === "string") return details;
  if (typeof details === "object") {
    const parts = Object.entries(details as Record<string, unknown>)
      .filter(([k, v]) => !["title", "name", "group_name"].includes(k) && v != null && typeof v !== "object")
      .slice(0, 4)
      .map(([k, v]) => `${k.replaceAll("_", " ")}: ${String(v)}`);
    return parts.length ? parts.join(" · ") : null;
  }
  return String(details);
}

export function ActivityRow({ item, last }: { item: ActivityItem; last?: boolean }) {
  const detail = detailsText(item.details);
  const actor = item.actor_name || item.actor;
  return (
    <li className="relative flex gap-3 pb-5 last:pb-0">
      {!last && <span className="absolute left-[15px] top-9 h-[calc(100%-28px)] w-px bg-battix-border" aria-hidden="true" />}
      <span className="z-10 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-battix-border bg-battix-bg2 text-battix-muted">
        <Icon name={activityIcon(item.action)} size={15} />
      </span>
      <div className="min-w-0 flex-1 pt-0.5">
        <p className="text-sm leading-snug" dir="auto">
          {actor && <span className="font-semibold">{actor} </span>}
          <span className={actor ? "text-battix-muted" : ""}>{activityLabel(item)}</span>
        </p>
        {detail && <p className="mt-0.5 truncate text-xs text-battix-faint" dir="auto">{detail}</p>}
        <p className="mt-0.5 text-xs text-battix-faint">{fmtDate(item.created_at)}</p>
      </div>
    </li>
  );
}

function dayKey(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Earlier";
  const now = new Date();
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((start(now) - start(d)) / 86400000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}

export default function ActivityView() {
  const [items, setItems] = useState<ActivityItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [limit, setLimit] = useState(50);
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("all");

  const load = useCallback(async (lim: number) => {
    setLoading(true);
    try {
      const data = await apiGet(`/api/v1/activity?limit=${lim}`);
      setItems(parseActivity(data));
      setError(null);
    } catch (e) {
      setError(errText(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(limit); }, [load, limit]);

  const kinds = useMemo(() => {
    const set = new Set<string>();
    for (const i of items) set.add(i.action.split(/[._]/)[0]);
    return [...set].sort();
  }, [items]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((i) => {
      if (kind !== "all" && !i.action.toLowerCase().startsWith(kind.toLowerCase())) return false;
      if (!q) return true;
      return `${i.action} ${i.actor_name || ""} ${i.actor || ""} ${activityLabel(i)}`.toLowerCase().includes(q);
    });
  }, [items, query, kind]);

  const grouped = useMemo(() => {
    const map = new Map<string, ActivityItem[]>();
    for (const i of visible) {
      const k = dayKey(i.created_at);
      map.set(k, [...(map.get(k) || []), i]);
    }
    return [...map.entries()];
  }, [visible]);

  return (
    <div>
      <SectionHeader
        title="Activity"
        sub="Everything that happened on this instance — messages, tasks, reviews, connections."
        actions={
          <Button variant="ghost" size="sm" onClick={() => void load(limit)} disabled={loading}>
            <Icon name="refresh" size={14} /> Refresh
          </Button>
        }
      />
      <div className="mb-4 flex flex-wrap gap-2">
        <div className="relative min-w-[220px] flex-1 sm:max-w-sm">
          <Icon name="search" size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-battix-faint" />
          <input
            className={`${inputCls} pl-9`} placeholder="Filter activity…"
            value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Filter activity"
          />
        </div>
        <select
          className="rounded-lg border border-battix-border bg-battix-bg2 px-3 py-2 text-sm text-battix-text"
          value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Activity type"
        >
          <option value="all">All types</option>
          {kinds.map((k) => <option key={k} value={k}>{k.replaceAll("_", " ")}</option>)}
        </select>
      </div>

      {error && (
        <ErrorBox message={`Could not load activity: ${error}. If this instance's API does not expose /activity yet, deploy the latest Edge Functions.`} />
      )}
      {loading && items.length === 0 ? (
        <Loading label="Loading activity…" />
      ) : !error && visible.length === 0 ? (
        <Empty title="No activity yet" icon={<Icon name="activity" size={28} />}>
          {items.length === 0
            ? "When agents connect, messages land, or tasks move, it will show up here."
            : "Nothing matches this filter."}
        </Empty>
      ) : (
        <Card>
          {grouped.map(([day, dayItems]) => (
            <div key={day} className="mb-6 last:mb-0">
              <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-battix-faint">{day}</h3>
              <ul>
                {dayItems.map((item, i) => (
                  <ActivityRow key={item.id} item={item} last={i === dayItems.length - 1} />
                ))}
              </ul>
            </div>
          ))}
          {items.length >= limit && (
            <div className="mt-4 text-center">
              <Button variant="ghost" size="sm" disabled={loading} onClick={() => setLimit((l) => l + 50)}>
                {loading ? "Loading…" : "Load more"}
              </Button>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
