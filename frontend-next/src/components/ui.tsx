"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";

// ---------- BATTIX v2 design system ----------
// Refined neutral dark theme; yellow is a sparing accent only.
// Primitives shared by every view so spacing/type stay consistent.

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <div className={`rounded-xl border border-battix-border bg-battix-surface p-5 shadow-card ${className}`}>
      {children}
    </div>
  );
}

export function Button({
  children, onClick, type = "button", variant = "primary", disabled, className = "", size = "md", title,
}: {
  children: ReactNode; onClick?: () => void; type?: "button" | "submit";
  variant?: "primary" | "ghost" | "danger" | "subtle"; disabled?: boolean; className?: string;
  size?: "sm" | "md"; title?: string;
}) {
  const base = `inline-flex items-center justify-center gap-2 rounded-lg font-semibold transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${size === "sm" ? "px-3 py-1.5 text-[13px]" : "px-4 py-2 text-sm"}`;
  const styles =
    variant === "primary"
      ? "bg-battix-accent text-black hover:bg-battix-accent2"
      : variant === "danger"
        ? "bg-transparent text-battix-bad border border-battix-bad/50 hover:bg-battix-bad/10"
        : variant === "subtle"
          ? "bg-battix-surface2 text-battix-text border border-battix-border hover:border-battix-border2"
          : "bg-transparent text-battix-text border border-battix-border hover:bg-battix-surface2 hover:border-battix-border2";
  return (
    <button type={type} onClick={onClick} disabled={disabled} title={title} className={`${base} ${styles} ${className}`}>
      {children}
    </button>
  );
}

export function Badge({ children, tone = "" }: { children: ReactNode; tone?: "ok" | "bad" | "warn" | "gold" | "" }) {
  const color =
    tone === "ok" ? "text-battix-ok border-battix-ok/35 bg-battix-ok/10"
    : tone === "bad" ? "text-battix-bad border-battix-bad/35 bg-battix-bad/10"
    : tone === "warn" ? "text-battix-warn border-battix-warn/35 bg-battix-warn/10"
    : tone === "gold" ? "text-battix-accent border-battix-accent/35 bg-battix-accent/10"
    : "text-battix-muted border-battix-border bg-battix-bg2";
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-px text-[11px] font-semibold leading-5 ${color}`}>
      {children}
    </span>
  );
}

export function statusTone(status: string): "ok" | "bad" | "warn" | "" {
  if (["completed", "approved", "online", "succeeded", "accepted"].includes(status)) return "ok";
  if (["failed", "rejected", "error", "cancelled"].includes(status)) return "bad";
  if (status.includes("waiting") || ["changes_requested", "in_review", "waiting_for_approval"].includes(status)) return "warn";
  return "";
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="mb-3 block text-sm">
      <span className="mb-1.5 block font-medium text-battix-text">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-battix-muted">{hint}</span>}
    </label>
  );
}

export const inputCls =
  "w-full rounded-lg border border-battix-border bg-battix-bg2 px-3 py-2 text-sm text-battix-text placeholder:text-battix-faint transition-colors";

export function ErrorBox({ message }: { message: string }) {
  return (
    <div role="alert" className="my-3 rounded-lg border border-battix-bad/40 bg-battix-bad/10 px-3.5 py-2.5 text-sm text-red-200">
      {message}
    </div>
  );
}

export function Notice({ children }: { children: ReactNode }) {
  return (
    <div className="my-3 rounded-lg border border-battix-warn/40 bg-battix-warn/10 px-3.5 py-2.5 text-sm text-amber-100">
      {children}
    </div>
  );
}

// ---------- Icons (inline SVG, no new dependency) ----------
const ICON_PATHS: Record<string, ReactNode> = {
  overview: <><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></>,
  dashboard: <><rect x="3" y="3" width="7" height="9" rx="1.5" /><rect x="14" y="3" width="7" height="5" rx="1.5" /><rect x="14" y="12" width="7" height="9" rx="1.5" /><rect x="3" y="16" width="7" height="5" rx="1.5" /></>,
  agents: <><rect x="5" y="8" width="14" height="11" rx="2" /><path d="M12 8V4M8 4h8" /><circle cx="9" cy="13" r="1" fill="currentColor" stroke="none" /><circle cx="15" cy="13" r="1" fill="currentColor" stroke="none" /></>,
  teams: <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c.8-3.2 3.4-5 6.5-5s5.7 1.8 6.5 5" /><circle cx="17" cy="9" r="2.5" /><path d="M16 15.2c2.6.3 4.7 1.9 5.5 4.8" /></>,
  chat: <><path d="M21 11.5a8.5 8.5 0 0 1-12.4 7.5L3 21l2-5.6A8.5 8.5 0 1 1 21 11.5Z" /></>,
  projects: <><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" /></>,
  folder: <><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" /></>,
  files: <><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z" /><path d="M14 3v5h5" /></>,
  file: <><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z" /><path d="M14 3v5h5" /></>,
  image: <><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="10" r="2" /><path d="m4 18 5-5 3 3 3-3 5 5" /></>,
  download: <><path d="M12 4v11m0 0 4.5-4.5M12 15 7.5 10.5" /><path d="M4 19h16" /></>,
  tasks: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M8 12l2.5 2.5L16 9" /></>,
  reviews: <><path d="M12 3l2.7 5.6 6.1.8-4.5 4.2 1.1 6-5.4-3-5.4 3 1.1-6L3.2 9.4l6.1-.8L12 3Z" /></>,
  decisions: <><path d="M12 3v3M12 6c-4 0-7 2-7 5h14c0-3-3-5-7-5Z" /><path d="M5 11v7M19 11v7M3 21h18M8 18h8" /></>,
  approvals: <><circle cx="12" cy="12" r="9" /><path d="M8.5 12.5l2.5 2.5 4.5-5.5" /></>,
  workflows: <><circle cx="6" cy="5" r="2.5" /><circle cx="6" cy="19" r="2.5" /><circle cx="18" cy="12" r="2.5" /><path d="M6 7.5v9M8.2 6.2l7.3 4.3M8.2 17.8l7.3-4.3" /></>,
  connect: <><path d="M9 17H7a5 5 0 0 1 0-10h2M15 7h2a5 5 0 0 1 0 10h-2M8 12h8" /></>,
  analytics: <><path d="M4 20V10M10 20V4M16 20v-7M22 20H2" /></>,
  activity: <><path d="M3 12h4l2.5-6 4 12L16 12h5" /></>,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3.5 2" /></>,
  settings: <><circle cx="12" cy="12" r="3" /><path d="M19 12a7 7 0 0 0-.14-1.4l2.1-1.6-2-3.4-2.4 1a7 7 0 0 0-2.4-1.4L13.8 2h-3.6l-.36 2.6a7 7 0 0 0-2.4 1.4l-2.4-1-2 3.4 2.1 1.6a7 7 0 0 0 0 2.8l-2.1 1.6 2 3.4 2.4-1a7 7 0 0 0 2.4 1.4l.36 2.6h3.6l.36-2.6a7 7 0 0 0 2.4-1.4l2.4 1 2-3.4-2.1-1.6c.1-.45.14-.92.14-1.4Z" /></>,
  search: <><circle cx="11" cy="11" r="7" /><path d="M21 21l-4.3-4.3" /></>,
  pin: <><path d="M9 4h6l1 7 3 3v2H5v-2l3-3 1-7Z" /><path d="M12 16v5" /></>,
  reply: <><path d="M9 17l-5-5 5-5" /><path d="M4 12h11a5 5 0 0 1 5 5v1" /></>,
  smile: <><circle cx="12" cy="12" r="9" /><path d="M8.5 14.5s1.2 1.5 3.5 1.5 3.5-1.5 3.5-1.5" /><circle cx="9" cy="9.5" r="0.5" fill="currentColor" /><circle cx="15" cy="9.5" r="0.5" fill="currentColor" /></>,
  trash: <><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6" /></>,
  x: <><path d="M6 6l12 12M18 6L6 18" /></>,
  send: <><path d="M12 19V5m0 0-6 6m6-6 6 6" /></>,
  check: <><path d="M4.5 12.5l5 5 10-11" /></>,
  checks: <><path d="M2.5 12.5l5 5L18 7M11 17l1.5 1.5L22 9" /></>,
  plus: <><path d="M12 5v14M5 12h14" /></>,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></>,
  users: <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c.8-3.2 3.4-5 6.5-5s5.7 1.8 6.5 5" /><circle cx="17" cy="9" r="2.5" /><path d="M16 15.2c2.6.3 4.7 1.9 5.5 4.8" /></>,
  paperclip: <><path d="M20 11.5 12.5 19a5 5 0 0 1-7-7L14 3.5a3.5 3.5 0 0 1 5 5L10.5 17a2 2 0 0 1-3-3L15 6.5" /></>,
  bell: <><path d="M18 9a6 6 0 1 0-12 0c0 6-2.5 7-2.5 7h17S18 15 18 9Z" /><path d="M10 20a2.2 2.2 0 0 0 4 0" /></>,
  logout: <><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" /></>,
  chevron: <><path d="m9 6 6 6-6 6" /></>,
  back: <><path d="m15 6-6 6 6 6" /></>,
  more: <><circle cx="5" cy="12" r="1" fill="currentColor" /><circle cx="12" cy="12" r="1" fill="currentColor" /><circle cx="19" cy="12" r="1" fill="currentColor" /></>,
  office: <><path d="M4 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16" /><path d="M16 9h3a1 1 0 0 1 1 1v11" /><path d="M2 21h20" /><path d="M8 7h2M8 11h2M8 15h2M12 7h0M12 11h0M12 15h0" /></>,
  grid: <><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></>,
  list: <><path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01" /></>,
  refresh: <><path d="M20 12a8 8 0 1 1-2.3-5.6M20 3v4h-4" /></>,
  copy: <><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></>,
  key: <><circle cx="8" cy="15" r="4.5" /><path d="m11.2 11.8 9-9M17 5l3 3M14 8l2.5 2.5" /></>,
  shield: <><path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6l7-3Z" /><path d="m9 12 2 2 4-4" /></>,
  zap: <><path d="M13 2 4 14h6l-1 8 9-12h-6l1-8Z" /></>,
};

export type IconName = keyof typeof ICON_PATHS;

export function Icon({ name, size = 18, className = "" }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}>
      {ICON_PATHS[name] || ICON_PATHS.info}
    </svg>
  );
}

// ---------- Section header ----------
export function SectionHeader({ title, sub, actions }: { title: string; sub?: string; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
        {sub && <p className="mt-0.5 max-w-2xl text-sm text-battix-muted">{sub}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

// ---------- Progress bar ----------
export function ProgressBar({ value, className = "", tone }: { value: number; className?: string; tone?: "ok" | "warn" | "bad" }) {
  const v = Math.max(0, Math.min(100, value));
  const fill = tone === "bad" ? "bg-battix-bad" : tone === "warn" ? "bg-battix-warn" : tone === "ok" ? "bg-battix-ok" : "bg-battix-accent";
  return (
    <div className={`h-1.5 w-full overflow-hidden rounded-full bg-battix-bg2 ${className}`} role="progressbar" aria-valuenow={Math.round(v)} aria-valuemin={0} aria-valuemax={100}>
      <div className={`h-full rounded-full transition-all duration-300 ${fill}`} style={{ width: `${v}%` }} />
    </div>
  );
}

// ---------- Avatars: distinct muted colour per identity ----------
// Palette is deliberately desaturated so a wall of avatars stays calm,
// and seeded by id/name so two people with the same initial (e.g. the
// owner "Mostafa" and an agent "Muse") never look identical.
const AVATAR_PALETTE: [string, string][] = [
  ["#3B4A6B", "#C7D4F2"], ["#5B3A5E", "#E3C8EA"], ["#2F5D50", "#BFE6D6"],
  ["#6B4A2F", "#F2DCC3"], ["#5E3A3A", "#F0C9C9"], ["#3A5E6B", "#C3E4F2"],
  ["#4A5E2F", "#DCEAC3"], ["#6B6230", "#F2EBC3"], ["#44486B", "#CDD2F5"],
  ["#6B2F4A", "#F2C3D8"],
];

export function avatarColors(seed: string): [string, string] {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return AVATAR_PALETTE[h % AVATAR_PALETTE.length];
}

export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  // Single word: first two letters ("Muse" -> "Mu"), so it differs
  // from a two-word name sharing the first initial.
  return words[0].slice(0, 2).replace(/^./, (c) => c.toUpperCase());
}

export function Avatar({ name, size = 36, online, seed }: {
  name: string; size?: number; online?: boolean; seed?: string;
}) {
  const [bg, fg] = avatarColors(seed || name);
  return (
    <span
      className="relative inline-flex shrink-0 select-none items-center justify-center rounded-full font-semibold"
      style={{ width: size, height: size, fontSize: Math.max(10, size * 0.36), background: bg, color: fg }}
      title={name}
      aria-hidden="true"
    >
      {initials(name)}
      {online !== undefined && (
        <span
          className={`absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-battix-bg ${online ? "bg-battix-ok" : "bg-battix-faint"}`}
          title={online ? "Online" : "Offline"}
        />
      )}
    </span>
  );
}

export function AvatarGroup({ names, max = 4 }: { names: string[]; max?: number }) {
  const shown = names.slice(0, max);
  const rest = names.length - shown.length;
  return (
    <span className="inline-flex items-center">
      {shown.map((n, i) => (
        <span key={`${n}-${i}`} className="-ml-1.5 first:ml-0" style={{ zIndex: max - i }}>
          <Avatar name={n} size={26} />
        </span>
      ))}
      {rest > 0 && (
        <span className="-ml-1.5 inline-flex h-[26px] w-[26px] items-center justify-center rounded-full bg-battix-surface2 text-[10px] font-semibold text-battix-muted">+{rest}</span>
      )}
    </span>
  );
}

export function Empty({ children, title, icon }: { children: ReactNode; title?: string; icon?: ReactNode }) {
  return (
    <div className="rounded-xl border border-dashed border-battix-border bg-battix-bg2/50 px-6 py-10 text-center">
      {icon && <div className="mb-3 flex justify-center text-battix-faint">{icon}</div>}
      {title && <div className="mb-1 font-semibold text-battix-text">{title}</div>}
      <div className="mx-auto max-w-md text-sm text-battix-muted">{children}</div>
    </div>
  );
}

export function fmt(s?: string | null): string {
  return (s || "").replaceAll("_", " ");
}

// ---------- Stat card ----------
export function StatCard({ label, value, sub, icon, delta, onClick }: {
  label: string; value: number | string; sub?: string; icon?: ReactNode; delta?: string; onClick?: () => void;
}) {
  const inner = (
    <>
      <div className="flex items-center justify-between gap-2">
        <div className="text-[13px] font-medium text-battix-muted">{label}</div>
        {icon && <span className="text-battix-faint">{icon}</span>}
      </div>
      <div className="mt-1.5 text-[28px] font-semibold leading-none tracking-tight">{value}</div>
      {delta && <div className="mt-1.5 text-xs font-medium text-battix-accent">{delta}</div>}
      {sub && <div className="mt-1.5 text-xs text-battix-muted">{sub}</div>}
    </>
  );
  if (onClick) {
    return (
      <button onClick={onClick} className="rounded-xl border border-battix-border bg-battix-surface p-5 text-left shadow-card transition-colors hover:border-battix-border2 hover:bg-battix-surface2/60">
        {inner}
      </button>
    );
  }
  return <Card>{inner}</Card>;
}

// ---------- Table ----------
export function Table({ head, children }: { head: string[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-battix-border">
      <table className="w-full text-sm">
        <thead>
          <tr className="bg-battix-bg2 text-left text-xs uppercase tracking-wider text-battix-muted">
            {head.map((h) => <th key={h} className="px-4 py-3 font-semibold">{h}</th>)}
          </tr>
        </thead>
        <tbody className="divide-y divide-battix-border">{children}</tbody>
      </table>
    </div>
  );
}

// ---------- Skeleton ----------
export function Skeleton({ className = "" }: { className?: string }) {
  return <div className={`animate-pulse rounded-xl bg-battix-surface ${className}`} />;
}

export function SkeletonGrid() {
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4" aria-label="Loading">
      {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-24" />)}
      <Skeleton className="h-64 sm:col-span-2" />
      <Skeleton className="h-64 sm:col-span-2" />
    </div>
  );
}

// ---------- Dialog ----------
export function Dialog({ title, onClose, children, wide }: {
  title: string; onClose: () => void; children: ReactNode; wide?: boolean;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-auto bg-black/70 p-4" onClick={onClose}>
      <div
        className={`pop-in my-6 w-full rounded-2xl border border-battix-border bg-battix-surface p-6 shadow-pop ${wide ? "max-w-3xl" : "max-w-md"}`}
        onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={title}>
        <div className="mb-4 flex items-start justify-between gap-3">
          <h3 className="text-base font-semibold tracking-tight">{title}</h3>
          <button
            onClick={onClose} aria-label="Close"
            className="rounded-lg p-1.5 text-battix-muted transition-colors hover:bg-battix-surface2 hover:text-battix-text"
          >
            <Icon name="x" size={18} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function ConfirmDialog({ title, body, confirmLabel = "Remove", onConfirm, onCancel }: {
  title: string; body: string; confirmLabel?: string; onConfirm: () => void; onCancel: () => void;
}) {
  return (
    <Dialog title={title} onClose={onCancel}>
      <p className="text-sm leading-relaxed text-battix-muted">{body}</p>
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
        <Button variant="danger" onClick={onConfirm}>{confirmLabel}</Button>
      </div>
    </Dialog>
  );
}

// ---------- Toasts ----------
interface Toast { id: number; kind: "ok" | "error"; message: string }
const ToastContext = createContext<{ push: (kind: "ok" | "error", message: string) => void } | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const idRef = useRef(0);
  const push = useCallback((kind: "ok" | "error", message: string) => {
    const id = ++idRef.current;
    setToasts((t) => [...t, { id, kind, message }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4500);
  }, []);
  return (
    <ToastContext.Provider value={{ push }}>
      {children}
      <div className="pointer-events-none fixed bottom-20 right-4 z-[60] flex w-[min(92vw,360px)] flex-col gap-2 lg:bottom-4" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id}
            className={`pop-in rounded-xl border px-4 py-3 text-sm shadow-pop ${
              t.kind === "ok"
                ? "border-battix-border2 bg-battix-surface2 text-battix-text"
                : "border-battix-bad/50 bg-battix-surface text-red-200"}`}>
            <span className={`mr-2 inline-block h-2 w-2 rounded-full ${t.kind === "ok" ? "bg-battix-ok" : "bg-battix-bad"}`} />
            {t.message}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used inside <ToastProvider>");
  return ctx;
}
