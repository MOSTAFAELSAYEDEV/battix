"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Avatar, Badge, Button, ErrorBox, Field, Icon, inputCls } from "@/components/ui";
import { CHECKIN_OPTIONS, checkinQuotaWarning, fmtDate } from "@/components/common";
import { apiGet, apiPatch, apiPost, errText, normalizeMessage, unwrapItem, unwrapList } from "@/lib/api";
import type { Agent, Group, Message, Task } from "@/lib/types";
import {
  agentColor, isOnline, skillsOf, CUSTOM_SLOTS,
  type BuiltinRoom, type CustomRoomDef, type OfficeRoom, type OfficeScene,
} from "@/components/office/scene";
import DashboardView from "@/components/views/dashboard";
import AgentsView from "@/components/views/agents";
import TasksView from "@/components/views/tasks";
import DecisionsView from "@/components/views/decisions";
import FilesView from "@/components/views/files";
import ActivityView from "@/components/views/activity";
import ConnectView from "@/components/views/connect";
import SettingsView from "@/components/views/settings";

// BATTIX Batcave v3: NO sidebar — every section is a place in the cave.
// Clicking a chamber flies the camera there and opens that section's
// REAL view in the side panel. Meeting chamber = chat; agents walk in
// and sit around the table. A bottom dock mirrors the places for
// accessibility/mobile; it is not a sidebar.

type Panel =
  | { kind: "agent"; agentId: string }
  | { kind: "meeting" }
  | { kind: "section"; room: BuiltinRoom }
  | { kind: "custom"; id: string }
  | null;

interface CustomRoom extends CustomRoomDef {
  link: string; // builtin section id or "" for a notes room
  notes: string;
}

const NAMES_KEY = "battix-room-names";
const CUSTOM_KEY = "battix-custom-rooms";
function loadJson<T>(key: string, fallback: T): T {
  try {
    if (typeof window === "undefined") return fallback;
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

const ROOM_META: Record<BuiltinRoom, { label: string; icon: string; place: string }> = {
  dashboard: { label: "Dashboard", icon: "🦇", place: "Batcomputer command center" },
  agents: { label: "Agents", icon: "🤖", place: "Agents Hall — every desk" },
  meeting: { label: "Chat", icon: "💬", place: "Meeting chamber" },
  tasks: { label: "Tasks", icon: "📌", place: "Hologram tickets board" },
  decisions: { label: "Decisions", icon: "⚖️", place: "Council table" },
  library: { label: "Library", icon: "📚", place: "Archive shelves · Files" },
  activity: { label: "Activity", icon: "📈", place: "Timeline wall" },
  connect: { label: "Connect", icon: "🌀", place: "Portal gateway" },
  settings: { label: "Settings", icon: "⚙️", place: "Control core reactor" },
  groups: { label: "Groups", icon: "👥", place: "Team tables" },
  system: { label: "System", icon: "🖥️", place: "Server core" },
};
const DOCK_ORDER: BuiltinRoom[] = [
  "dashboard", "agents", "meeting", "groups", "tasks", "decisions",
  "library", "activity", "connect", "settings", "system",
];
// classic view id -> cave place
const VIEW_TO_ROOM: Record<string, BuiltinRoom> = {
  dashboard: "dashboard", agents: "agents", chat: "meeting", tasks: "tasks",
  decisions: "decisions", files: "library", activity: "activity",
  connect: "connect", settings: "settings",
};

export default function OfficeView({
  initialGroupId, onClassic, onSignOut,
}: {
  initialGroupId?: string | null;
  onClassic?: (view: string, groupId?: string, createGroup?: boolean) => void;
  onSignOut?: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sceneRef = useRef<OfficeScene | null>(null);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [groups, setGroups] = useState<Group[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [groupId, setGroupId] = useState<string | null>(initialGroupId || null);
  const [panel, setPanel] = useState<Panel>(null);
  const [roomNames, setRoomNames] = useState<Record<string, string>>(() => loadJson(NAMES_KEY, {}));
  const [customRooms, setCustomRooms] = useState<CustomRoom[]>(() => loadJson(CUSTOM_KEY, []));
  const [addOpen, setAddOpen] = useState(false);
  const [editingName, setEditingName] = useState<string | null>(null);
  const roomNamesRef = useRef(roomNames);
  roomNamesRef.current = roomNames;
  const customRoomsRef = useRef(customRooms);
  customRoomsRef.current = customRooms;

  useEffect(() => {
    try { window.localStorage.setItem(NAMES_KEY, JSON.stringify(roomNames)); } catch { /* private mode */ }
    sceneRef.current?.setRoomNames(roomNames);
  }, [roomNames]);
  useEffect(() => {
    try { window.localStorage.setItem(CUSTOM_KEY, JSON.stringify(customRooms)); } catch { /* private mode */ }
    sceneRef.current?.setCustomRooms(customRooms);
  }, [customRooms]);

  const labelFor = useCallback(
    (room: BuiltinRoom) => roomNames[room]?.trim() || ROOM_META[room].label,
    [roomNames],
  );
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
        onRoomClick: (room) => openRoomRef.current(room),
      });
      sceneRef.current = scene;
      scene.setCustomRooms(customRoomsRef.current);
      scene.setRoomNames(roomNamesRef.current);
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

  const openRoom = useCallback((room: OfficeRoom) => {
    sceneRef.current?.flyToRoom(room);
    if (room === "meeting") startMeeting(false);
    else if (room in ROOM_META) setPanel({ kind: "section", room: room as BuiltinRoom });
    else setPanel({ kind: "custom", id: room });
  }, [startMeeting]);

  const renameRoom = useCallback((room: string, name: string) => {
    setRoomNames((prev) => ({ ...prev, [room]: name.trim() }));
    setCustomRooms((prev) =>
      prev.map((r) => (r.id === room ? { ...r, name: name.trim() || r.name } : r)),
    );
    setEditingName(null);
  }, []);

  const addRoom = useCallback((def: Omit<CustomRoom, "id" | "slot" | "notes">) => {
    setCustomRooms((prev) => {
      const used = new Set(prev.map((r) => r.slot));
      const slot = CUSTOM_SLOTS.findIndex((_, i) => !used.has(i));
      if (slot < 0) return prev;
      const room: CustomRoom = {
        ...def, id: `custom-${Date.now().toString(36)}`, slot, notes: "",
      };
      setTimeout(() => openRoomRef.current(room.id), 80);
      return [...prev, room];
    });
    setAddOpen(false);
  }, []);
  const openRoomRef = useRef(openRoom);
  openRoomRef.current = openRoom;

  // Views inside panels navigate between cave places, not out of the cave.
  const panelNavigate = useCallback((view: string, nextGroup?: string) => {
    if (nextGroup) setGroupId(nextGroup);
    const room = VIEW_TO_ROOM[view];
    if (room) openRoom(room);
    else if (view === "office") { sceneRef.current?.flyToRoom(null); setPanel(null); }
  }, [openRoom]);

  const selectedAgent =
    panel?.kind === "agent" ? agents.find((a) => a.id === panel.agentId) : undefined;
  const panelIcon =
    panel?.kind === "agent" ? "🤖"
    : panel?.kind === "meeting" ? "💬"
    : panel?.kind === "custom" ? customRooms.find((r) => r.id === panel.id)?.icon || "🏠"
    : panel?.kind === "section" ? ROOM_META[panel.room].icon : "🦇";
  const panelTitle =
    panel?.kind === "agent" ? selectedAgent?.name || "Agent"
    : panel?.kind === "meeting" ? `Meeting — ${groups.find((g) => g.id === groupId)?.name || "group"}`
    : panel?.kind === "custom" ? customRooms.find((r) => r.id === panel.id)?.name || "Custom room"
    : panel?.kind === "section" ? labelFor(panel.room) : "";
  const panelSubtitle =
    panel?.kind === "agent" ? selectedAgent?.title || "Agent profile"
    : panel?.kind === "meeting" ? "Meeting chamber · live chat"
    : panel?.kind === "custom" ? "Custom chamber"
    : panel?.kind === "section" ? ROOM_META[panel.room].place : "";
  // Reserve space for the open hologram panel (desktop) so dock/hint
  // never slide under it; on mobile the panel is a bottom sheet instead.
  const dockReserve = !panel ? "" : panel.kind === "section" ? "sm:right-[620px]" : "sm:right-[460px]";
  const hintReserve = !panel ? "" : panel.kind === "section"
    ? "sm:left-[calc((100%-612px)/2)] sm:max-w-[calc(100%-628px)]"
    : "sm:left-[calc((100%-452px)/2)] sm:max-w-[calc(100%-468px)]";

  return (
    <div className="relative h-full min-h-0 w-full overflow-hidden bg-[#05070b]">
      <canvas ref={canvasRef} className="block h-full w-full touch-none" aria-label="BATTIX Batcave" />

      {/* toolbar */}
      <div className="absolute left-3 top-3 flex max-w-[calc(100%-24px)] flex-wrap items-center gap-2">
        <div className="holo-glass rounded-2xl px-3.5 py-2">
          <div className="flex items-center gap-2 text-sm font-extrabold tracking-wide text-[#ffde00]">
            <span className="flex h-6 w-11 items-center justify-center rounded-[50%] border-2 border-[#ffde00] bg-black" aria-hidden>
              <svg viewBox="0 0 100 42" className="h-4 w-8" fill="#ffde00">
                <polygon points="2,10 20,25 30,12 42,26 47,14 50,20 53,14 58,26 70,12 80,25 98,10 86,33 68,27 58,38 50,30 42,38 32,27 14,33" />
              </svg>
            </span>
            BATTIX Batcave
          </div>
          <div className="text-[11px] text-[#a9cdd9]">
            {agents.length} agent{agents.length === 1 ? "" : "s"} · {agents.filter(isOnline).length} online
            {meeting ? " · meeting in session" : " · every section is a place — click a chamber"}
          </div>
        </div>
        {groups.length > 0 && (
          <select
            aria-label="Meeting group"
            className="holo-glass rounded-xl px-2.5 py-2 text-sm font-medium"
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
            className="holo-glass rounded-xl px-3.5 py-2 text-sm font-extrabold text-[#ffde00] transition hover:brightness-125"
          >
            End meeting · back to desks
          </button>
        )}
        <button
          onClick={() => { sceneRef.current?.flyToRoom(null); setPanel(null); }}
          className="holo-glass rounded-xl px-3.5 py-2 text-sm font-bold transition hover:brightness-125"
        >
          🦇 Overview
        </button>
        <button
          onClick={() => setAddOpen(true)}
          title="Add a new chamber to the cave"
          className="holo-glass rounded-xl px-3 py-2 text-sm font-extrabold text-[#ffde00] transition hover:brightness-125"
        >
          ＋ Room
        </button>
        {onClassic && (
          <button
            onClick={() => onClassic("dashboard")}
            title="Classic pages with sidebar"
            className="holo-glass rounded-xl px-3 py-2 text-sm font-bold transition hover:brightness-125"
          >
            ☰ Classic
          </button>
        )}
        {onSignOut && (
          <button
            onClick={onSignOut}
            title="Sign out"
            aria-label="Sign out"
            className="holo-glass rounded-xl px-3 py-2 text-sm font-bold transition hover:brightness-125"
          >
            ⏻
          </button>
        )}
      </div>

      <div
        className={`pointer-events-none absolute bottom-[84px] left-1/2 z-10 hidden w-max max-w-[calc(100%-16px)] -translate-x-1/2 overflow-hidden text-ellipsis whitespace-nowrap holo-glass rounded-full px-4 py-1.5 text-center text-[11px] font-bold sm:block sm:text-xs ${hintReserve}`}
      >
        <span className="text-[#ffde00]">W A S D</span> / arrows fly ·{" "}
        <span className="text-[#ffde00]">Q / E</span> or <span className="text-[#ffde00]">− / +</span> zoom ·{" "}
        <span className="text-[#ffde00]">Shift</span> faster · drag orbit · scroll zoom ·{" "}
        <span className="text-[#ffde00]">Esc</span> overview
      </div>

      {/* bottom dock: the cave places (accessibility / mobile) */}
      <nav
        aria-label="Batcave places"
        className={`absolute bottom-2 left-2 right-2 z-10 mx-auto flex w-fit max-w-[calc(100%-16px)] gap-0.5 holo-glass overflow-x-auto rounded-2xl p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:gap-1 sm:p-1.5 ${dockReserve}`}
      >
        {DOCK_ORDER.map((room) => {
          const meta = ROOM_META[room];
          const active =
            (panel?.kind === "section" && panel.room === room) ||
            (panel?.kind === "meeting" && room === "meeting");
          return (
            <button
              key={room}
              onClick={() => openRoom(room)}
              title={`${labelFor(room)} — ${meta.place}`}
              aria-label={`${labelFor(room)}: ${meta.place}`}
              aria-current={active ? "page" : undefined}
              className={`relative flex shrink-0 flex-col items-center gap-0.5 rounded-xl px-2 py-1 text-[10px] font-bold transition sm:px-2.5 sm:py-1.5 ${
                active
                  ? "bg-[#ffde00] text-black"
                  : "text-slate-100 hover:bg-cyan-300/15 hover:text-cyan-200"
              }`}
            >
              <span className="text-sm leading-none sm:text-base" aria-hidden>{meta.icon}</span>
              <span className="hidden sm:inline">{labelFor(room)}</span>
              {room === "tasks" && openTasks.length > 0 && (
                <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-[#ffde00] px-1 text-[9px] font-extrabold text-black ring-1 ring-black/40">
                  {openTasks.length}
                </span>
              )}
            </button>
          );
        })}
        {customRooms.map((room) => {
          const active = panel?.kind === "custom" && panel.id === room.id;
          return (
            <button
              key={room.id}
              onClick={() => openRoom(room.id)}
              title={`${room.name} — custom chamber`}
              aria-label={`${room.name}: custom chamber`}
              aria-current={active ? "page" : undefined}
              className={`flex shrink-0 flex-col items-center gap-0.5 rounded-xl px-2 py-1 text-[10px] font-bold transition sm:px-2.5 sm:py-1.5 ${
                active ? "bg-[#ffde00] text-black" : "text-slate-100 hover:bg-cyan-300/15 hover:text-cyan-200"
              }`}
            >
              <span className="text-sm leading-none sm:text-base" aria-hidden>{room.icon}</span>
              <span className="hidden max-w-[72px] truncate sm:inline">{room.name}</span>
            </button>
          );
        })}
        <button
          onClick={() => setAddOpen(true)}
          title="Add a new chamber"
          aria-label="Add a new chamber"
          className="flex shrink-0 flex-col items-center gap-0.5 rounded-xl px-2 py-1 text-[10px] font-extrabold text-[#ffde00] transition hover:bg-white/10 sm:px-2.5 sm:py-1.5"
        >
          <span className="text-sm leading-none sm:text-base" aria-hidden>＋</span>
          <span className="hidden sm:inline">Room</span>
        </button>
      </nav>

      {addOpen && (
        <AddRoomDialog
          freeSlots={CUSTOM_SLOTS.length - customRooms.length}
          onClose={() => setAddOpen(false)}
          onAdd={addRoom}
        />
      )}

      {loading && (
        <div className="absolute bottom-24 left-3 holo-glass rounded-xl px-3 py-2 text-sm">
          Loading your team…
        </div>
      )}
      {error && (
        <div className="absolute bottom-24 left-3 max-w-sm">
          <ErrorBox message={error} />
        </div>
      )}
      {!loading && agents.length === 0 && (
        <div className="absolute bottom-24 left-3 holo-glass max-w-sm rounded-2xl px-4 py-3 text-sm">
          No agents yet — walk to the <b>🌀 Connect portal</b> and they will get a desk in the Agents Hall.
        </div>
      )}

      {/* organized hologram panel / mobile bottom sheet */}
      {panel && (
        <div
          key={panel.kind === "section" ? panel.room : panel.kind === "agent" ? panel.agentId : panel.kind === "custom" ? panel.id : "meeting"}
          className={`holo-panel holo-glass inset-x-0 bottom-0 z-20 max-h-[78%] sm:inset-x-auto sm:bottom-4 sm:right-4 sm:top-4 sm:max-h-none ${
            panel.kind === "section" ? "sm:w-[min(580px,92vw)]" : "sm:w-[min(420px,92vw)]"
          }`}
          role="dialog"
          aria-label={`${panelTitle} hologram panel`}
        >
          <div className="holo-scan" aria-hidden />
          <div className="holo-beam" aria-hidden />
          <div className="holo-base" aria-hidden />
          <span className="holo-corner tl" aria-hidden />
          <span className="holo-corner tr" aria-hidden />
          <span className="holo-corner bl" aria-hidden />
          <span className="holo-corner br" aria-hidden />
          <div className="holo-header flex items-center gap-3 px-4 py-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-cyan-300/40 bg-cyan-300/10 text-lg" aria-hidden>
              {panelIcon}
            </span>
            <div className="min-w-0 flex-1">
              <h3 className="truncate text-[15px] font-extrabold tracking-wide text-[#eefbff]" dir="auto">
                {panelTitle}
              </h3>
              <div className="flex items-center gap-1.5 truncate text-[11px] font-semibold text-[#a9cdd9]">
                <span className="holo-live-dot shrink-0" aria-hidden />
                <span className="truncate">{panelSubtitle} · Hologram live</span>
                <svg viewBox="0 0 100 42" className="ml-1 h-3 w-7 shrink-0" fill="#ffde00" aria-hidden>
                  <polygon points="2,10 20,25 30,12 42,26 47,14 50,20 53,14 58,26 70,12 80,25 98,10 86,33 68,27 58,38 50,30 42,38 32,27 14,33" />
                </svg>
              </div>
            </div>
            {panel.kind !== "agent" && editingName === null && (
              <button
                aria-label="Rename this room"
                title="Rename this room"
                onClick={() =>
                  setEditingName(
                    panel.kind === "meeting"
                      ? labelFor("meeting")
                      : panel.kind === "custom"
                        ? customRooms.find((r) => r.id === panel.id)?.name || ""
                        : labelFor(panel.room),
                  )
                }
                className="shrink-0 rounded-lg p-1.5 text-[#a9cdd9] transition hover:bg-cyan-300/15 hover:text-white"
              >
                ✏️
              </button>
            )}
            {onClassic && (panel.kind === "section" || panel.kind === "meeting") && (
              <button
                aria-label="Open classic page"
                title="Open classic page"
                onClick={() =>
                  onClassic(
                    panel.kind === "meeting"
                      ? "chat"
                      : panel.room === "library"
                        ? "files"
                        : panel.room === "groups" || panel.room === "system"
                          ? "dashboard"
                          : panel.room,
                    groupId || undefined,
                  )
                }
                className="shrink-0 rounded-lg p-1.5 text-[#a9cdd9] transition hover:bg-cyan-300/15 hover:text-white"
              >
                ⧉
              </button>
            )}
            <button
              aria-label="Back to cave overview"
              title="Back to cave overview"
              onClick={() => { sceneRef.current?.flyToRoom(null); setPanel(null); }}
              className="shrink-0 rounded-lg px-2 py-1.5 text-xs font-extrabold text-[#ffde00] transition hover:bg-cyan-300/15"
            >
              🦇 Overview
            </button>
            <button
              aria-label="Close panel"
              onClick={() => setPanel(null)}
              className="shrink-0 rounded-lg p-1.5 text-[#a9cdd9] transition hover:bg-cyan-300/15 hover:text-white"
            >
              <Icon name="x" size={16} />
            </button>
          </div>
          {editingName !== null && panel.kind !== "agent" && (
            <form
              className="relative z-[2] flex items-center gap-2 border-b border-cyan-300/25 bg-cyan-300/5 px-4 py-2.5"
              onSubmit={(e) => {
                e.preventDefault();
                renameRoom(
                  panel.kind === "meeting" ? "meeting" : panel.kind === "custom" ? panel.id : panel.room,
                  editingName,
                );
              }}
            >
              <input
                className={`${inputCls} flex-1`}
                value={editingName}
                onChange={(e) => setEditingName(e.target.value)}
                placeholder="Room name"
                aria-label="Room name"
                autoFocus
                maxLength={40}
              />
              <Button type="submit" size="sm">Save</Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setEditingName(null)}>
                Cancel
              </Button>
            </form>
          )}
          <div className="holo-scroll px-4 py-3">
            {panel.kind === "custom" && (
              <CustomRoomPanel
                room={customRooms.find((r) => r.id === panel.id)}
                onNotes={(notes) =>
                  setCustomRooms((prev) => prev.map((r) => (r.id === panel.id ? { ...r, notes } : r)))
                }
                onOpenSection={(view) => panelNavigate(view)}
                onTasks={() => openRoom("tasks")}
                onDelete={() => {
                  setCustomRooms((prev) => prev.filter((r) => r.id !== panel.id));
                  setPanel(null);
                  sceneRef.current?.flyToRoom(null);
                }}
              />
            )}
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
            {panel.kind === "section" && (
              <SectionPanel
                room={panel.room}
                groupId={groupId}
                groups={groups}
                agents={agents}
                tasks={tasks}
                onNavigate={panelNavigate}
                onOpenGroup={(id) => { setGroupId(id); openRoom("meeting"); }}
                onCreateGroup={() => onClassic?.("chat", undefined, true)}
                onAgent={(id) => {
                  sceneRef.current?.focusAgent(id);
                  setPanel({ kind: "agent", agentId: id });
                }}
              />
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

// ---------- Section places: real views inside the cave panel ----------

function SectionPanel({
  room, groupId, groups, agents, tasks, onNavigate, onOpenGroup, onCreateGroup, onAgent,
}: {
  room: BuiltinRoom;
  groupId: string | null;
  groups: Group[];
  agents: Agent[];
  tasks: Task[];
  onNavigate: (view: string, groupId?: string) => void;
  onOpenGroup: (id: string) => void;
  onCreateGroup: () => void;
  onAgent: (id: string) => void;
}) {
  switch (room) {
    case "dashboard": return <DashboardView onNavigate={onNavigate} />;
    case "agents": return <AgentsView />;
    case "tasks": return <TasksView onNavigate={onNavigate} />;
    case "decisions": return <DecisionsView initialGroupId={groupId} />;
    case "library": return <FilesView onNavigate={onNavigate} />;
    case "activity": return <ActivityView />;
    case "connect": return <ConnectView onNavigate={onNavigate} />;
    case "settings": return <SettingsView />;
    case "groups":
      return (
        <GroupsPanel groups={groups} agents={agents} onOpenGroup={onOpenGroup} onCreateGroup={onCreateGroup} />
      );
    case "system":
      return (
        <SystemPanel agents={agents} groups={groups} tasks={tasks} onNavigate={onNavigate} onAgent={onAgent} />
      );
    default:
      return <p className="text-sm text-battix-muted">This chamber opens from its place in the cave.</p>;
  }
}

function GroupsPanel({
  groups, agents, onOpenGroup, onCreateGroup,
}: {
  groups: Group[];
  agents: Agent[];
  onOpenGroup: (id: string) => void;
  onCreateGroup: () => void;
}) {
  return (
    <div>
      <p className="mb-3 text-sm text-battix-muted">
        Team tables of the cave. Open a group and everyone gathers in the Meeting chamber to chat.
      </p>
      <div className="space-y-2">
        {groups.length === 0 && (
          <p className="py-4 text-center text-sm text-battix-muted">
            No groups yet. Create one and add your connected agents.
          </p>
        )}
        {groups.map((g) => (
          <button
            key={g.id}
            onClick={() => onOpenGroup(g.id)}
            className="flex w-full items-center gap-3 rounded-2xl border border-battix-border bg-battix-bg2 p-3 text-left hover:border-battix-accent/50"
          >
            <Avatar name={g.name} size={40} seed={g.id} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-bold" dir="auto">{g.name}</span>
              <span className="block truncate text-xs text-battix-muted" dir="auto">
                {g.topic || g.category || "Open in the Meeting chamber"}
              </span>
            </span>
            <span aria-hidden>💬</span>
          </button>
        ))}
      </div>
      <Button variant="ghost" size="sm" onClick={onCreateGroup} className="mt-4 w-full">
        ＋ Create group
      </Button>
      <p className="mt-3 text-xs text-battix-faint">
        {agents.length} agent{agents.length === 1 ? "" : "s"} live in the Agents Hall.
      </p>
    </div>
  );
}

function SystemPanel({
  agents, groups, tasks, onNavigate, onAgent,
}: {
  agents: Agent[];
  groups: Group[];
  tasks: Task[];
  onNavigate: (view: string) => void;
  onAgent: (id: string) => void;
}) {
  const online = agents.filter(isOnline);
  const open = tasks.filter((t) => !["completed", "approved", "cancelled", "rejected"].includes(t.status));
  const stats: [string, string][] = [
    ["Agents", `${agents.length} (${online.length} online)`],
    ["Groups", String(groups.length)],
    ["Open tasks", String(open.length)],
    ["Instance", "Self-hosted · your Supabase + Cloudflare"],
  ];
  return (
    <div>
      <p className="mb-3 text-sm text-battix-muted">
        The server core of your instance. Connect and Settings are their own chambers in the cave.
      </p>
      <div className="mb-4 grid grid-cols-2 gap-2">
        {stats.map(([k, v]) => (
          <div key={k} className="rounded-2xl border border-battix-border bg-battix-bg2 p-3">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-battix-faint">{k}</div>
            <div className="mt-1 text-sm font-bold">{v}</div>
          </div>
        ))}
      </div>
      <div className="mb-4 grid grid-cols-2 gap-2">
        <Button variant="ghost" onClick={() => onNavigate("connect")}>🌀 Connect portal</Button>
        <Button variant="ghost" onClick={() => onNavigate("settings")}>⚙️ Settings core</Button>
      </div>
      <div className="space-y-2">
        {agents.map((a) => (
          <button
            key={a.id}
            onClick={() => onAgent(a.id)}
            className="flex w-full items-center gap-3 rounded-2xl border border-battix-border bg-battix-bg2 p-3 text-left hover:border-battix-border2"
          >
            <span className="flex h-10 w-10 items-center justify-center rounded-xl text-lg"
              style={{ background: agentColor(a.id) }} aria-hidden>🦇</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-bold" dir="auto">{a.name}</span>
              <span className="block truncate text-xs text-battix-muted">
                {a.title || a.role} · checks every {a.checkin_interval_minutes || 15} min
              </span>
            </span>
            <Badge tone={isOnline(a) ? "ok" : "bad"}>{isOnline(a) ? "Online" : "Away"}</Badge>
          </button>
        ))}
        {agents.length === 0 && (
          <p className="py-3 text-center text-sm text-battix-muted">No agents connected yet.</p>
        )}
      </div>
    </div>
  );
}

// ---------- Add a custom chamber ----------

const ROOM_ICONS = ["🏠", "🎯", "🚀", "🎨", "💻", "📊", "🧪", "🎬", "🛒", "💡", "🔐", "🌙"];
const ROOM_LINKS: [string, string][] = [
  ["", "Notes room (custom)"],
  ["dashboard", "Dashboard"], ["agents", "Agents"], ["chat", "Chat / Meeting"],
  ["tasks", "Tasks"], ["decisions", "Decisions"], ["files", "Library / Files"],
  ["activity", "Activity"], ["connect", "Connect"], ["settings", "Settings"],
];

function AddRoomDialog({
  freeSlots, onClose, onAdd,
}: {
  freeSlots: number;
  onClose: () => void;
  onAdd: (def: Omit<CustomRoom, "id" | "slot" | "notes">) => void;
}) {
  const [name, setName] = useState("");
  const [icon, setIcon] = useState("🎯");
  const [color, setColor] = useState("#2ec4b6");
  const [link, setLink] = useState("");
  return (
    <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/70 p-4" onClick={onClose}>
      <form
        className="holo-panel holo-dialog holo-glass w-full max-w-sm p-5"
        onClick={(e) => e.stopPropagation()}
        role="dialog" aria-label="Add a room"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim() && freeSlots > 0) onAdd({ name: name.trim(), icon, color, link });
        }}
      >
        <div className="holo-scan" aria-hidden /><span className="holo-corner tl" aria-hidden /><span className="holo-corner tr" aria-hidden /><span className="holo-corner bl" aria-hidden /><span className="holo-corner br" aria-hidden /><h3 className="relative z-[2] mb-1 text-base font-extrabold text-[#eefbff]">🦇 ＋ New chamber</h3>
        <p className="mb-4 text-sm text-battix-muted">
          It gets a glass chamber in a free slot of the cave
          {freeSlots > 0 ? ` (${freeSlots} slot${freeSlots === 1 ? "" : "s"} free)` : " — the cave is full"}.
        </p>
        <Field label="Room name">
          <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Marketing HQ" maxLength={40} autoFocus required dir="auto" />
        </Field>
        <Field label="Icon">
          <div className="flex flex-wrap gap-1.5">
            {ROOM_ICONS.map((i) => (
              <button key={i} type="button" onClick={() => setIcon(i)} aria-label={`Icon ${i}`}
                className={`rounded-xl border px-2.5 py-1.5 text-lg ${
                  icon === i ? "border-battix-accent bg-battix-accent/15" : "border-battix-border bg-battix-bg2"
                }`}>
                {i}
              </button>
            ))}
          </div>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Glow color">
            <input type="color" className="h-11 w-full cursor-pointer rounded-xl border border-battix-border bg-battix-bg2 p-1"
              value={color} onChange={(e) => setColor(e.target.value)} aria-label="Room color" />
          </Field>
          <Field label="Opens">
            <select className={inputCls} value={link} onChange={(e) => setLink(e.target.value)}>
              {ROOM_LINKS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
            </select>
          </Field>
        </div>
        <div className="mt-2 flex gap-2">
          <Button type="submit" disabled={!name.trim() || freeSlots <= 0} className="flex-1">
            Build chamber
          </Button>
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
        </div>
      </form>
    </div>
  );
}

function CustomRoomPanel({
  room, onNotes, onOpenSection, onTasks, onDelete,
}: {
  room: CustomRoom | undefined;
  onNotes: (notes: string) => void;
  onOpenSection: (view: string) => void;
  onTasks: () => void;
  onDelete: () => void;
}) {
  if (!room) return <p className="text-sm text-battix-muted">This chamber was removed.</p>;
  return (
    <div>
      <p className="mb-3 text-sm text-battix-muted">
        Your own chamber in the cave. Rename it with ✏️ above; notes are saved on this device.
      </p>
      {room.link && (
        <Button className="mb-3 w-full" onClick={() => onOpenSection(room.link)}>
          Open {ROOM_LINKS.find(([v]) => v === room.link)?.[1] || room.link}
        </Button>
      )}
      <Field label="Notes">
        <textarea
          className={`${inputCls} min-h-[140px] resize-y`}
          value={room.notes}
          onChange={(e) => onNotes(e.target.value)}
          placeholder="What happens in this room? Plans, reminders, links…"
          dir="auto"
        />
      </Field>
      <div className="grid grid-cols-2 gap-2">
        <Button variant="ghost" onClick={onTasks}>📌 Tasks board</Button>
        <Button variant="ghost" onClick={onDelete}>🗑 Delete room</Button>
      </div>
    </div>
  );
}
