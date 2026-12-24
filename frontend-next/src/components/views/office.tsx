"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Avatar, Badge, Button, ErrorBox, Field, Icon, inputCls } from "@/components/ui";
import { CHECKIN_OPTIONS, checkinQuotaWarning, fmtDate } from "@/components/common";
import { apiDelete, apiGet, apiPatch, apiPost, errText, unwrapItem, unwrapList } from "@/lib/api";
import type { Agent, Group, GroupMember, Task } from "@/lib/types";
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
import ChatView from "@/components/views/chat";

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
  const [menuOpen, setMenuOpen] = useState(false);
  const [touchHint, setTouchHint] = useState(true);
  const sheetTouchY = useRef<number | null>(null);
  useEffect(() => {
    const t = setTimeout(() => setTouchHint(false), 6000);
    return () => clearTimeout(t);
  }, []);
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
  const meetingRef = useRef(false);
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
      meetingRef.current = false;
      setMeeting(false);
      sceneRef.current?.setMeeting(false);
      sceneRef.current?.setHighlighted([]);
    }, 3 * 60 * 1000);
  }, []);

  const startMeeting = useCallback((fly = true) => {
    // Already in session: clicking Meeting Room again only flies the
    // camera and opens chat — agents stay seated, no walk out/in.
    if (!meetingRef.current) {
      meetingRef.current = true;
      setMeeting(true);
      sceneRef.current?.setMeeting(true);
      sceneRef.current?.pokeBubbles();
    }
    if (fly) sceneRef.current?.flyToRoom("meeting");
    setPanel({ kind: "meeting" });
    bumpInactivity();
  }, [bumpInactivity]);
  const startMeetingRef = useRef(startMeeting);
  startMeetingRef.current = startMeeting;

  const endMeeting = useCallback(() => {
    if (!meetingRef.current) return; // walk back once only
    meetingRef.current = false;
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
    <div className="relative h-full min-h-0 w-full overflow-hidden overscroll-none bg-[#05070b]">
      <canvas ref={canvasRef} className="block h-full w-full touch-none select-none" style={{ touchAction: "none" }} aria-label="BATTIX Batcave" />

      {/* toolbar */}
      <div className="absolute inset-x-2 top-[calc(env(safe-area-inset-top,0px)+0.5rem)] z-30 flex items-center gap-1.5 sm:inset-x-auto sm:left-3 sm:top-3 sm:max-w-[calc(100%-24px)] sm:flex-wrap sm:gap-2">
        <div className="holo-glass min-w-0 shrink rounded-2xl px-2.5 py-1.5 sm:px-3.5 sm:py-2">
          <div className="flex items-center gap-2 text-sm font-extrabold tracking-wide text-[#ffde00]">
            <span className="flex h-5 w-9 shrink-0 items-center justify-center rounded-[50%] border-2 border-[#ffde00] bg-black sm:h-6 sm:w-11" aria-hidden>
              <svg viewBox="0 0 100 42" className="h-4 w-8" fill="#ffde00">
                <polygon points="2,10 20,25 30,12 42,26 47,14 50,20 53,14 58,26 70,12 80,25 98,10 86,33 68,27 58,38 50,30 42,38 32,27 14,33" />
              </svg>
            </span>
            <span className="hidden min-[420px]:inline">BATTIX Batcave</span>
            <span className="min-[420px]:hidden">BATTIX</span>
            <span
              className={`h-2 w-2 shrink-0 rounded-full sm:hidden ${agents.some(isOnline) ? "bg-emerald-400" : "bg-slate-500"}`}
              aria-label={`${agents.filter(isOnline).length} agents online`}
            />
          </div>
          <div className="hidden text-[11px] text-[#c9c4b2] sm:block">
            {agents.length} agent{agents.length === 1 ? "" : "s"} · {agents.filter(isOnline).length} online
            {meeting ? " · meeting in session" : " · every section is a place — click a chamber"}
          </div>
        </div>
        {groups.length > 0 && (
          <select
            aria-label="Meeting group"
            className="holo-glass min-h-[44px] min-w-0 max-w-[104px] flex-1 truncate rounded-xl px-2 py-2 text-xs font-medium sm:min-h-0 sm:max-w-none sm:flex-none sm:px-2.5 sm:text-sm"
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
            aria-label="Call meeting"
            className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl bg-[#ffde00] px-2.5 py-2 text-sm font-extrabold text-black shadow-lg transition hover:brightness-105 sm:min-h-0 sm:min-w-0 sm:px-3.5"
          >
            📣<span className="hidden sm:inline">&nbsp;Call meeting</span>
          </button>
        ) : (
          <button
            onClick={endMeeting}
            aria-label="End meeting, back to desks"
            className="holo-glass flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl px-2.5 py-2 text-sm font-extrabold text-[#ffde00] transition hover:brightness-125 sm:min-h-0 sm:min-w-0 sm:px-3.5"
          >
            ⏹<span className="hidden sm:inline">&nbsp;End meeting · back to desks</span>
          </button>
        )}
        <button
          onClick={() => { sceneRef.current?.flyToRoom(null); setPanel(null); }}
          className="holo-glass hidden rounded-xl px-3.5 py-2 text-sm font-bold transition hover:brightness-125 sm:block"
        >
          🦇 Overview
        </button>
        <button
          onClick={() => setAddOpen(true)}
          title="Add a new chamber to the cave"
          className="holo-glass hidden rounded-xl px-3 py-2 text-sm font-extrabold text-[#ffde00] transition hover:brightness-125 sm:block"
        >
          ＋ Room
        </button>
        {onClassic && (
          <button
            onClick={() => onClassic("dashboard")}
            title="Classic pages with sidebar"
            className="holo-glass hidden rounded-xl px-3 py-2 text-sm font-bold transition hover:brightness-125 sm:block"
          >
            ☰ Classic
          </button>
        )}
        {onSignOut && (
          <button
            onClick={onSignOut}
            title="Sign out"
            aria-label="Sign out"
            className="holo-glass hidden rounded-xl px-3 py-2 text-sm font-bold transition hover:brightness-125 sm:block"
          >
            ⏻
          </button>
        )}
        {/* mobile overflow menu */}
        <div className="relative shrink-0 sm:hidden">
          <button
            aria-label="More actions"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((v) => !v)}
            className="holo-glass flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-lg font-extrabold text-[#ffde00]"
          >
            ⋯
          </button>
          {menuOpen && (
            <div className="holo-glass absolute right-0 top-[calc(100%+6px)] z-40 flex w-52 flex-col gap-1 rounded-2xl p-1.5" role="menu">
              <button role="menuitem" className="min-h-[48px] rounded-xl px-3 text-left text-sm font-bold hover:bg-yellow-300/15"
                onClick={() => { setMenuOpen(false); sceneRef.current?.flyToRoom(null); setPanel(null); }}>
                🦇 Overview
              </button>
              <button role="menuitem" className="min-h-[48px] rounded-xl px-3 text-left text-sm font-bold text-[#ffde00] hover:bg-yellow-300/15"
                onClick={() => { setMenuOpen(false); setAddOpen(true); }}>
                ＋ Add room
              </button>
              {onClassic && (
                <button role="menuitem" className="min-h-[48px] rounded-xl px-3 text-left text-sm font-bold hover:bg-yellow-300/15"
                  onClick={() => { setMenuOpen(false); onClassic("dashboard"); }}>
                  ☰ Classic pages
                </button>
              )}
              {onSignOut && (
                <button role="menuitem" className="min-h-[48px] rounded-xl px-3 text-left text-sm font-bold hover:bg-yellow-300/15"
                  onClick={() => { setMenuOpen(false); onSignOut(); }}>
                  ⏻ Sign out
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      <div
        className={`pointer-events-none absolute bottom-[84px] left-1/2 z-10 hidden w-max max-w-[calc(100%-16px)] -translate-x-1/2 overflow-hidden text-ellipsis whitespace-nowrap holo-glass rounded-full px-4 py-1.5 text-center text-[11px] font-bold sm:block sm:text-xs ${hintReserve}`}
      >
        <span className="text-[#ffde00]">W A S D</span> / arrows fly ·{" "}
        <span className="text-[#ffde00]">Q / E</span> or <span className="text-[#ffde00]">− / +</span> zoom ·{" "}
        <span className="text-[#ffde00]">Shift</span> faster · drag orbit · scroll zoom ·{" "}
        <span className="text-[#ffde00]">Esc</span> overview
      </div>

      {touchHint && !panel && (
        <div className="pointer-events-none absolute bottom-[calc(env(safe-area-inset-bottom,0px)+76px)] left-1/2 z-10 w-max max-w-[calc(100%-16px)] -translate-x-1/2 holo-glass rounded-full px-4 py-1.5 text-center text-[11px] font-bold sm:hidden">
          👆 drag to orbit · pinch to zoom · tap a chamber
        </div>
      )}

      {/* bottom dock: the cave places (accessibility / mobile) */}
      <div className={`pointer-events-none absolute bottom-[calc(env(safe-area-inset-bottom,0px)+0.5rem)] left-2 right-2 z-10 sm:bottom-2 ${dockReserve}`}>
      <nav
        aria-label="Batcave places"
        className={`pointer-events-auto relative mx-auto flex w-fit max-w-full snap-x snap-mandatory scroll-px-3 gap-0.5 holo-glass overflow-x-auto overscroll-x-contain rounded-2xl p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:gap-1 sm:p-1.5`}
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
              className={`relative flex min-h-[48px] min-w-[52px] shrink-0 snap-start flex-col items-center justify-center gap-0.5 rounded-xl px-2 py-1 text-[9px] font-bold leading-tight transition sm:min-h-0 sm:min-w-0 sm:px-2.5 sm:py-1.5 sm:text-[10px] ${
                active
                  ? "bg-[#ffde00] text-black"
                  : "text-slate-100 hover:bg-yellow-300/15 hover:text-yellow-200"
              }`}
            >
              <span className="text-sm leading-none sm:text-base" aria-hidden>{meta.icon}</span>
              <span className="max-w-[56px] text-center sm:max-w-none">{labelFor(room)}</span>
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
              className={`flex min-h-[48px] min-w-[52px] shrink-0 snap-start flex-col items-center justify-center gap-0.5 rounded-xl px-2 py-1 text-[9px] font-bold leading-tight transition sm:min-h-0 sm:min-w-0 sm:px-2.5 sm:py-1.5 sm:text-[10px] ${
                active ? "bg-[#ffde00] text-black" : "text-slate-100 hover:bg-yellow-300/15 hover:text-yellow-200"
              }`}
            >
              <span className="text-sm leading-none sm:text-base" aria-hidden>{room.icon}</span>
              <span className="max-w-[56px] truncate text-center sm:max-w-[72px]">{room.name}</span>
            </button>
          );
        })}
        <button
          onClick={() => setAddOpen(true)}
          title="Add a new chamber"
          aria-label="Add a new chamber"
          className="flex min-h-[48px] min-w-[52px] shrink-0 snap-start flex-col items-center justify-center gap-0.5 rounded-xl px-2 py-1 text-[9px] font-extrabold leading-tight text-[#ffde00] transition hover:bg-white/10 sm:min-h-0 sm:min-w-0 sm:px-2.5 sm:py-1.5 sm:text-[10px]"
        >
          <span className="text-sm leading-none sm:text-base" aria-hidden>＋</span>
          <span>Room</span>
        </button>
      </nav>
      <div aria-hidden className="pointer-events-none absolute inset-y-0 left-0 w-6 rounded-l-2xl bg-gradient-to-r from-[#05070b]/80 to-transparent sm:hidden" />
      <div aria-hidden className="pointer-events-none absolute inset-y-0 right-0 w-6 rounded-r-2xl bg-gradient-to-l from-[#05070b]/80 to-transparent sm:hidden" />
      </div>

      {addOpen && (
        <AddRoomDialog
          freeSlots={CUSTOM_SLOTS.length - customRooms.length}
          onClose={() => setAddOpen(false)}
          onAdd={addRoom}
        />
      )}

      {loading && (
        <div className="absolute bottom-32 left-3 sm:bottom-24 holo-glass rounded-xl px-3 py-2 text-sm">
          Loading your team…
        </div>
      )}
      {error && (
        <div className="absolute bottom-32 left-3 sm:bottom-24 max-w-sm">
          <ErrorBox message={error} />
        </div>
      )}
      {!loading && agents.length === 0 && (
        <div className="absolute bottom-32 left-3 sm:bottom-24 holo-glass max-w-sm rounded-2xl px-4 py-3 text-sm">
          No agents yet — walk to the <b>🌀 Connect portal</b> and they will get a desk in the Agents Hall.
        </div>
      )}

      {/* organized hologram panel / mobile bottom sheet */}
      {panel && (
        <div
          key={panel.kind === "section" ? panel.room : panel.kind === "agent" ? panel.agentId : panel.kind === "custom" ? panel.id : "meeting"}
          className={`holo-panel holo-glass inset-x-0 bottom-0 z-20 max-h-[78dvh] pb-[env(safe-area-inset-bottom,0px)] sm:inset-x-auto sm:bottom-4 sm:right-4 sm:top-4 sm:max-h-none sm:pb-0 ${
            panel.kind === "section" || panel.kind === "meeting" ? "sm:w-[min(580px,92vw)]" : "sm:w-[min(420px,92vw)]"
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
          <div
            className="relative z-[2] flex shrink-0 touch-none items-center justify-center pb-1 pt-2 sm:hidden"
            aria-hidden
            onTouchStart={(e) => { sheetTouchY.current = e.touches[0].clientY; }}
            onTouchMove={(e) => {
              if (sheetTouchY.current !== null && e.touches[0].clientY - sheetTouchY.current > 64) {
                sheetTouchY.current = null;
                setPanel(null);
              }
            }}
            onTouchEnd={() => { sheetTouchY.current = null; }}
          >
            <span className="h-1.5 w-12 rounded-full bg-yellow-200/50" />
          </div>
          <div className="holo-header flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2.5 sm:flex-nowrap sm:gap-3 sm:px-4 sm:py-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-yellow-300/40 bg-yellow-300/10 text-base sm:h-10 sm:w-10 sm:text-lg" aria-hidden>
              {panelIcon}
            </span>
            <div className="min-w-0 flex-1">
              <h3 className="line-clamp-2 break-words text-[15px] font-extrabold leading-snug tracking-wide text-[#f7f5ec]" dir="auto">
                {panelTitle}
              </h3>
              <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] font-semibold leading-snug text-[#c9c4b2]">
                <span className="holo-live-dot shrink-0" aria-hidden />
                <span className="min-w-0 break-words">{panelSubtitle} · Hologram live</span>
                <svg viewBox="0 0 100 42" className="ml-1 hidden h-3 w-7 shrink-0 sm:block" fill="#ffde00" aria-hidden>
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
                className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-lg p-1.5 text-[#c9c4b2] transition hover:bg-yellow-300/15 hover:text-white sm:min-h-0 sm:min-w-0"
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
                className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-lg p-1.5 text-[#c9c4b2] transition hover:bg-yellow-300/15 hover:text-white sm:min-h-0 sm:min-w-0"
              >
                ⧉
              </button>
            )}
            <button
              aria-label="Back to cave overview"
              title="Back to cave overview"
              onClick={() => { sceneRef.current?.flyToRoom(null); setPanel(null); }}
              className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-lg px-2 py-1.5 text-xs font-extrabold text-[#ffde00] transition hover:bg-yellow-300/15 sm:min-h-0 sm:min-w-0"
            >
              🦇<span className="hidden sm:inline">&nbsp;Overview</span>
            </button>
            <button
              aria-label="Close panel"
              onClick={() => setPanel(null)}
              className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-lg p-1.5 text-[#c9c4b2] transition hover:bg-yellow-300/15 hover:text-white sm:min-h-0 sm:min-w-0"
            >
              <Icon name="x" size={16} />
            </button>
          </div>
          {editingName !== null && panel.kind !== "agent" && (
            <form
              className="relative z-[2] flex items-center gap-2 border-b border-yellow-300/25 bg-yellow-300/5 px-4 py-2.5"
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
          <div className={panel.kind === "meeting" ? "relative z-[2] flex min-h-0 flex-1 flex-col" : "holo-scroll px-4 py-3"}>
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
              <ChatView
                embedded
                groupId={groupId}
                onSelectGroup={(id) => {
                  setGroupId(id);
                  // Switching group: its agents gather in the chamber.
                  if (id) {
                    sceneRef.current?.setMeeting(true);
                    sceneRef.current?.pokeBubbles();
                    void apiGet(`/api/v1/groups/${id}/members`)
                      .then((d) => {
                        const ms = unwrapList<GroupMember>(d, "members");
                        sceneRef.current?.setHighlighted(
                          ms.map((m) => m.agent?.id).filter((x): x is string => !!x),
                        );
                      })
                      .catch(() => undefined);
                  }
                  bumpInactivity();
                }}
                onNavigate={(view) => panelNavigate(view)}
                onActivity={(mentionedIds) => {
                  bumpInactivity();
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
                onGroupsChanged={() => void loadAll()}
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

// ---------- Section places: real views inside the cave panel ----------

function SectionPanel({
  room, groupId, groups, agents, tasks, onNavigate, onOpenGroup, onGroupsChanged, onAgent,
}: {
  room: BuiltinRoom;
  groupId: string | null;
  groups: Group[];
  agents: Agent[];
  tasks: Task[];
  onNavigate: (view: string, groupId?: string) => void;
  onOpenGroup: (id: string) => void;
  onGroupsChanged: () => void;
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
        <GroupsPanel groups={groups} agents={agents} activeGroupId={groupId} onOpenGroup={onOpenGroup} onGroupsChanged={onGroupsChanged} />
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
  groups, agents, activeGroupId, onOpenGroup, onGroupsChanged,
}: {
  groups: Group[];
  agents: Agent[];
  activeGroupId: string | null;
  onOpenGroup: (id: string) => void;
  onGroupsChanged: () => void;
}) {
  const [expanded, setExpanded] = useState<string | null>(activeGroupId);
  const [members, setMembers] = useState<Record<string, GroupMember[]>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [topic, setTopic] = useState("");
  const [picked, setPicked] = useState<string[]>([]);

  const loadMembers = useCallback(async (gid: string) => {
    try {
      const d = await apiGet(`/api/v1/groups/${gid}/members`);
      setMembers((prev) => ({ ...prev, [gid]: unwrapList<GroupMember>(d, "members") }));
    } catch (e) { setError(errText(e)); }
  }, []);

  useEffect(() => { if (expanded) void loadMembers(expanded); }, [expanded, loadMembers]);

  async function addAgent(gid: string, agentId: string) {
    setBusy(agentId); setError(null);
    try {
      await apiPost(`/api/v1/groups/${gid}/members`, { agent_id: agentId });
      await loadMembers(gid); onGroupsChanged();
    } catch (e) { setError(errText(e)); } finally { setBusy(null); }
  }
  async function removeAgent(gid: string, agentId: string) {
    setBusy(agentId); setError(null);
    try {
      await apiDelete(`/api/v1/groups/${gid}/members/${agentId}`);
      await loadMembers(gid); onGroupsChanged();
    } catch (e) { setError(errText(e)); } finally { setBusy(null); }
  }
  async function createGroup(e: FormEvent) {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy("create"); setError(null);
    try {
      const data = await apiPost("/api/v1/groups", {
        name: name.trim(), topic: topic.trim() || null, member_agent_ids: picked,
      });
      const created = unwrapItem<Group>(data, "group");
      setCreating(false); setName(""); setTopic(""); setPicked([]);
      onGroupsChanged();
      if (created?.id) onOpenGroup(created.id); // straight into its meeting chat
    } catch (err) { setError(errText(err)); } finally { setBusy(null); }
  }

  return (
    <div>
      <p className="mb-3 text-sm text-battix-muted">
        Team tables of the cave. Open a group and its agents gather in the Meeting
        chamber to chat. Expand a group to see members and add or remove agents.
      </p>
      {error && <ErrorBox message={error} />}
      <div className="space-y-2">
        {groups.length === 0 && !creating && (
          <p className="py-4 text-center text-sm text-battix-muted">
            No groups yet. Create one below and pick which connected agents join it.
          </p>
        )}
        {groups.map((g) => {
          const open = expanded === g.id;
          const mem = members[g.id] || [];
          const memberAgentIds = new Set(mem.map((m) => m.agent?.id).filter(Boolean));
          const addable = agents.filter((a) => !a.disabled && !memberAgentIds.has(a.id));
          return (
            <div key={g.id} className="rounded-2xl border border-battix-border bg-battix-bg2">
              <div className="flex items-center gap-3 p-3">
                <Avatar name={g.name} size={40} seed={g.id} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-bold" dir="auto">
                    {g.name}{g.id === activeGroupId ? " · current" : ""}
                  </span>
                  <span className="block truncate text-xs text-battix-muted" dir="auto">
                    {g.agent_count != null
                      ? `${g.agent_count} agent${g.agent_count === 1 ? "" : "s"} · ${g.human_count ?? 0} person${g.human_count === 1 ? "" : "s"}`
                      : g.topic || "Group"}
                    {g.topic ? ` — ${g.topic}` : ""}
                  </span>
                </span>
                <Button size="sm" variant="ghost" onClick={() => setExpanded(open ? null : g.id)}>
                  {open ? "Hide" : "Members"}
                </Button>
                <Button size="sm" onClick={() => onOpenGroup(g.id)}>💬 Open chat</Button>
              </div>
              {open && (
                <div className="border-t border-battix-border px-3 py-2.5">
                  {mem.length === 0 ? (
                    <p className="py-1 text-[13px] text-battix-muted">Loading members…</p>
                  ) : mem.map((m) => (
                    <div key={m.id} className="flex items-center gap-2.5 py-1.5">
                      <Avatar name={m.agent?.name || m.profile?.display_name || "Member"} size={28}
                        seed={m.agent?.id || m.profile?.id || m.id}
                        online={m.agent ? isOnline(m.agent) : undefined} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold" dir="auto">
                          {m.agent?.name || m.profile?.display_name || "Member"}
                        </span>
                        <span className="block truncate text-xs text-battix-muted">
                          {m.agent ? `${m.agent.title || m.agent.role} · ${isOnline(m.agent) ? "online" : "away"}` : m.role}
                        </span>
                      </span>
                      {m.agent && (
                        <button
                          onClick={() => void removeAgent(g.id, m.agent!.id)}
                          disabled={busy === m.agent.id}
                          className="rounded-lg border border-battix-border px-2 py-1 text-[11px] font-semibold text-battix-muted hover:border-red-400/60 hover:text-red-300 disabled:opacity-50"
                        >
                          {busy === m.agent.id ? "…" : "Remove"}
                        </button>
                      )}
                    </div>
                  ))}
                  <h5 className="mt-3 text-[11px] font-bold uppercase tracking-wider text-battix-faint">
                    Add an agent to {g.name}
                  </h5>
                  {addable.length === 0 ? (
                    <p className="py-1.5 text-[13px] text-battix-muted">
                      {agents.length === 0
                        ? "No connected agents yet — connect one in the Connect chamber, then add it here."
                        : "Every connected agent is already in this group."}
                    </p>
                  ) : addable.map((a) => (
                    <div key={a.id} className="flex items-center gap-2.5 py-1.5">
                      <Avatar name={a.name} size={28} seed={a.id} online={isOnline(a)} />
                      <span className="min-w-0 flex-1 truncate text-sm font-semibold" dir="auto">
                        {a.name} <span className="font-normal text-battix-muted">· {a.title || a.role}</span>
                      </span>
                      <Button size="sm" disabled={busy === a.id} onClick={() => void addAgent(g.id, a.id)}>
                        {busy === a.id ? "Adding…" : "＋ Add"}
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {creating ? (
        <form onSubmit={createGroup} className="mt-4 rounded-2xl border border-battix-accent/40 bg-battix-bg2 p-3.5">
          <h4 className="mb-2 text-sm font-bold">Create group</h4>
          <Field label="Group name">
            <input className={inputCls} value={name} dir="auto" required autoFocus
              onChange={(e) => setName(e.target.value)} placeholder="e.g. Marketing team" />
          </Field>
          <Field label="Topic (optional)" hint="What this group is for — agents read it.">
            <input className={inputCls} value={topic} dir="auto"
              onChange={(e) => setTopic(e.target.value)} placeholder="e.g. Plan and review campaigns" />
          </Field>
          <Field label="Agents in this group" hint="Only connected agents can be added. You can change this later from Members.">
            {agents.filter((a) => !a.disabled).length === 0 ? (
              <p className="text-[13px] text-battix-muted">
                No connected agents yet. Create the group now and add agents after connecting them.
              </p>
            ) : (
              <div className="space-y-1.5">
                {agents.filter((a) => !a.disabled).map((a) => (
                  <label key={a.id} className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-battix-border bg-battix-bg px-3 py-2 text-sm">
                    <input type="checkbox" checked={picked.includes(a.id)}
                      onChange={(e) => setPicked((p) => e.target.checked ? [...p, a.id] : p.filter((x) => x !== a.id))} />
                    <Avatar name={a.name} size={24} seed={a.id} online={isOnline(a)} />
                    <span className="min-w-0 flex-1 truncate font-medium" dir="auto">{a.name}</span>
                    <Badge>{a.title || a.role}</Badge>
                  </label>
                ))}
              </div>
            )}
          </Field>
          <div className="mt-3 flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setCreating(false)}>Cancel</Button>
            <Button type="submit" size="sm" disabled={busy === "create" || !name.trim()}>
              {busy === "create" ? "Creating…" : "Create & open chat"}
            </Button>
          </div>
        </form>
      ) : (
        <Button size="sm" onClick={() => setCreating(true)} className="mt-4 w-full">
          ＋ Create group
        </Button>
      )}
      <p className="mt-3 text-xs text-battix-faint">
        {agents.length} agent{agents.length === 1 ? "" : "s"} live in the Agents Hall.
        Switch groups anytime from the chips at the top of the Meeting chat.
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
        <div className="holo-scan" aria-hidden /><span className="holo-corner tl" aria-hidden /><span className="holo-corner tr" aria-hidden /><span className="holo-corner bl" aria-hidden /><span className="holo-corner br" aria-hidden /><h3 className="relative z-[2] mb-1 text-base font-extrabold text-[#f7f5ec]">🦇 ＋ New chamber</h3>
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
