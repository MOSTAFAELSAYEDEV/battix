"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";

// ---------- BATTIX design system ----------
// Dark near-black / charcoal / gold identity. Every view is built from these
// primitives so spacing, typography, and hierarchy stay consistent.

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={`spotlight rounded-2xl border border-battix-border bg-battix-surface p-5 shadow-[0_1px_0_rgba(255,255,255,0.02)_inset,0_12px_32px_-16px_rgba(0,0,0,0.7)] ${className}`}
      onMouseMove={(e) => {
        const el = e.currentTarget;
        const rect = el.getBoundingClientRect();
        el.style.setProperty("--mx", `${e.clientX - rect.left}px`);
        el.style.setProperty("--my", `${e.clientY - rect.top}px`);
      }}
    >
      {children}
    </div>
  );
}

export function Button({
  children, onClick, type = "button", variant = "primary", disabled, className = "", size = "md",
}: {
  children: ReactNode; onClick?: () => void; type?: "button" | "submit";
  variant?: "primary" | "ghost" | "danger"; disabled?: boolean; className?: string;
  size?: "sm" | "md";
}) {
  const base = `inline-flex items-center justify-center gap-2 rounded-xl font-bold transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${size === "sm" ? "px-3 py-1.5 text-xs" : "px-4 py-2 text-sm"}`;
  const styles =
    variant === "primary"
      ? "btn-shine bg-battix-accent text-black hover:bg-battix-accent2 shadow-[0_6px_20px_-6px_rgba(245,197,24,0.55)]"
      : variant === "danger"
        ? "bg-transparent text-battix-bad border border-battix-bad/60 hover:bg-battix-bad/10"
        : "bg-transparent text-battix-text border border-battix-border hover:bg-battix-surface hover:border-battix-accent2/50";
  return (
    <button type={type} onClick={onClick} disabled={disabled} className={`${base} ${styles} ${className}`}>
      {children}
    </button>
  );
}

export function Badge({ children, tone = "" }: { children: ReactNode; tone?: "ok" | "bad" | "warn" | "gold" | "" }) {
  const color =
    tone === "ok" ? "text-battix-ok border-battix-ok/40 bg-battix-ok/10"
    : tone === "bad" ? "text-battix-bad border-battix-bad/40 bg-battix-bad/10"
    : tone === "warn" ? "text-battix-warn border-battix-warn/40 bg-battix-warn/10"
    : tone === "gold" ? "text-battix-accent border-battix-accent2/60 bg-battix-accent/10"
    : "text-battix-muted border-battix-border bg-battix-bg2";
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold tracking-wide ${color}`}>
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
      <span className="mb-1.5 block font-semibold text-battix-text">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-battix-muted">{hint}</span>}
    </label>
  );
}

export const inputCls =
  "w-full rounded-xl border border-battix-border bg-battix-bg2 px-3.5 py-2.5 text-sm text-battix-text placeholder:text-battix-muted/60 transition-colors focus:border-battix-accent2";

export function ErrorBox({ message }: { message: string }) {
  return (
    <div role="alert" className="my-3 rounded-xl border border-battix-bad/50 bg-battix-bad/10 px-4 py-3 text-sm text-red-200">
      {message}
    </div>
  );
}

export function Notice({ children }: { children: ReactNode }) {
  return (
    <div className="my-3 rounded-xl border border-battix-accent2/60 bg-battix-accent/10 px-4 py-3 text-sm text-yellow-100">
      {children}
    </div>
  );
}

// ---------- Icons (inline SVG, no new dependency) ----------
const ICON_PATHS: Record<string, ReactNode> = {
  overview: <><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></>,
  agents: <><rect x="5" y="8" width="14" height="11" rx="2" /><path d="M12 8V4M8 4h8" /><circle cx="9" cy="13" r="1" fill="currentColor" stroke="none" /><circle cx="15" cy="13" r="1" fill="currentColor" stroke="none" /></>,
  teams: <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c.8-3.2 3.4-5 6.5-5s5.7 1.8 6.5 5" /><circle cx="17" cy="9" r="2.5" /><path d="M16 15.2c2.6.3 4.7 1.9 5.5 4.8" /></>,
  chat: <><path d="M21 12a8 8 0 0 1-8 8H4l2.3-2.9A8 8 0 1 1 21 12Z" /><path d="M8.5 12h.01M12 12h.01M15.5 12h.01" /></>,
  projects: <><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" /></>,
  tasks: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M8 12l2.5 2.5L16 9" /></>,
  reviews: <><path d="M12 3l2.7 5.6 6.1.8-4.5 4.2 1.1 6-5.4-3-5.4 3 1.1-6L3.2 9.4l6.1-.8L12 3Z" /></>,
  approvals: <><circle cx="12" cy="12" r="9" /><path d="M8.5 12.5l2.5 2.5 4.5-5.5" /></>,
  workflows: <><circle cx="6" cy="5" r="2.5" /><circle cx="6" cy="19" r="2.5" /><circle cx="18" cy="12" r="2.5" /><path d="M6 7.5v9M8.2 6.2l7.3 4.3M8.2 17.8l7.3-4.3" /></>,
  analytics: <><path d="M4 20V10M10 20V4M16 20v-7M22 20H2" /></>,
  activity: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3.5 2" /></>,
  settings: <><circle cx="12" cy="12" r="3" /><path d="M19 12a7 7 0 0 0-.14-1.4l2.1-1.6-2-3.4-2.4 1a7 7 0 0 0-2.4-1.4L13.8 2h-3.6l-.36 2.6a7 7 0 0 0-2.4 1.4l-2.4-1-2 3.4 2.1 1.6a7 7 0 0 0 0 2.8l-2.1 1.6 2 3.4 2.4-1a7 7 0 0 0 2.4 1.4l.36 2.6h3.6l.36-2.6a7 7 0 0 0 2.4-1.4l2.4 1 2-3.4-2.1-1.6c.1-.45.14-.92.14-1.4Z" /></>,
  search: <><circle cx="11" cy="11" r="7" /><path d="M21 21l-4.3-4.3" /></>,
  pin: <><path d="M9 4h6l1 7 3 3v2H5v-2l3-3 1-7Z" /><path d="M12 16v5" /></>,
  reply: <><path d="M9 17l-5-5 5-5" /><path d="M4 12h11a5 5 0 0 1 5 5v1" /></>,
  smile: <><circle cx="12" cy="12" r="9" /><path d="M8.5 14.5s1.2 1.5 3.5 1.5 3.5-1.5 3.5-1.5" /><circle cx="9" cy="9.5" r="0.5" fill="currentColor" /><circle cx="15" cy="9.5" r="0.5" fill="currentColor" /></>,
  trash: <><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6" /></>,
  x: <><path d="M6 6l12 12M18 6L6 18" /></>,
  send: <><path d="M21 3L10 14M21 3l-7 18-4-7-7-4 18-7Z" /></>,
  check: <><path d="M4.5 12.5l5 5 10-11" /></>,
  checks: <><path d="M2.5 12.5l5 5L18 7M11 17l1.5 1.5L22 9" /></>,
  plus: <><path d="M12 5v14M5 12h14" /></>,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></>,
  users: <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c.8-3.2 3.4-5 6.5-5s5.7 1.8 6.5 5" /></>,
  paperclip: <><path d="M20 11.5 12.5 19a5 5 0 0 1-7-7L14 3.5a3.5 3.5 0 0 1 5 5L10.5 17a2 2 0 0 1-3-3L15 6.5" /></>,
  bell: <><path d="M18 9a6 6 0 1 0-12 0c0 6-2.5 7-2.5 7h17S18 15 18 9Z" /><path d="M10 20a2.2 2.2 0 0 0 4 0" /></>,
  logout: <><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" /></>,
};

export function Icon({ name, size = 18, className = "" }: { name: keyof typeof ICON_PATHS; size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}>
      {ICON_PATHS[name]}
    </svg>
  );
}

// ---------- Section header ----------
export function SectionHeader({ title, sub, actions }: { title: string; sub?: string; actions?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 className="text-xl font-extrabold tracking-tight">{title}</h2>
        {sub && <p className="mt-0.5 text-sm text-battix-muted">{sub}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

// ---------- Progress bar ----------
export function ProgressBar({ value, className = "" }: { value: number; className?: string }) {
  const v = Math.max(0, Math.min(100, value));
  return (
    <div className={`h-1.5 w-full overflow-hidden rounded-full bg-battix-bg2 ${className}`} role="progressbar" aria-valuenow={v} aria-valuemin={0} aria-valuemax={100}>
      <div className="h-full rounded-full bg-gradient-to-r from-battix-accent2 to-battix-accent transition-all" style={{ width: `${v}%` }} />
    </div>
  );
}

// ---------- Avatar group (stacked initials) ----------
export function AvatarGroup({ names, max = 4 }: { names: string[]; max?: number }) {
  const shown = names.slice(0, max);
  const rest = names.length - shown.length;
  return (
    <span className="inline-flex items-center">
      {shown.map((n, i) => (
        <span key={`${n}-${i}`} className="-ml-1.5 inline-flex h-7 w-7 items-center justify-center rounded-full border-2 border-battix-surface bg-battix-bg2 text-[10px] font-extrabold text-battix-accent first:ml-0" title={n}>
          {n.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join("") || "?"}
        </span>
      ))}
      {rest > 0 && (
        <span className="-ml-1.5 inline-flex h-7 w-7 items-center justify-center rounded-full border-2 border-battix-surface bg-battix-surface text-[10px] font-bold text-battix-muted">+{rest}</span>
      )}
    </span>
  );
}

export function Empty({ children, title, icon }: { children: ReactNode; title?: string; icon?: ReactNode }) {
  return (
    <div className="rounded-2xl border border-dashed border-battix-border bg-battix-bg2/50 px-6 py-10 text-center">
      {icon && <div className="mb-3 flex justify-center text-battix-muted">{icon}</div>}
      {title && <div className="mb-1 font-bold text-battix-text">{title}</div>}
      <div className="text-sm text-battix-muted">{children}</div>
    </div>
  );
}

export function fmt(s?: string | null): string {
  return (s || "").replaceAll("_", " ");
}

// ---------- Avatar with presence ----------
export function Avatar({ name, size = 36, online }: { name: string; size?: number; online?: boolean }) {
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join("") || "?";
  return (
    <span className="relative inline-flex shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-battix-accent/90 to-battix-accent2 font-extrabold text-black"
      style={{ width: size, height: size, fontSize: size * 0.38 }}>
      {initials}
      {online !== undefined && (
        <span className={`absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-battix-surface ${online ? "bg-battix-ok" : "bg-battix-muted"}`} title={online ? "Online" : "Offline"} />
      )}
    </span>
  );
}

// ---------- Stat card ----------
export function StatCard({ label, value, sub, icon, delta }: {
  label: string; value: number | string; sub?: string; icon?: ReactNode; delta?: string;
}) {
  return (
    <Card className="relative overflow-hidden">
      <div className="absolute inset-x-0 top-0 h-0.5 bg-gradient-to-r from-battix-accent/70 via-battix-accent2/40 to-transparent" />
      <div className="flex items-start justify-between gap-2">
        <div className="text-sm text-battix-muted">{label}</div>
        {icon && <span className="text-battix-accent">{icon}</span>}
      </div>
      <div className="mt-1 text-3xl font-extrabold tracking-tight">{value}</div>
      {delta && <div className="mt-1 text-xs font-semibold text-battix-accent">{delta}</div>}
      {sub && <div className="mt-1 text-xs text-battix-muted">{sub}</div>}
    </Card>
  );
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

// ---------- Dialog (modal) ----------
export function Dialog({ title, onClose, children, wide }: {
  title: string; onClose: () => void; children: ReactNode; wide?: boolean;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-auto bg-black/75 p-4 backdrop-blur-[2px]" onClick={onClose}>
      <div
        className={`my-6 w-full rounded-2xl border border-battix-border bg-battix-surface p-6 shadow-2xl animate-[fadeUp_0.18s_ease-out] ${wide ? "max-w-3xl" : "max-w-md"}`}
        onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={title}>
        <div className="mb-4 flex items-start justify-between gap-3">
          <h3 className="text-lg font-extrabold tracking-tight">{title}</h3>
          <Button variant="ghost" className="px-3 py-1 text-sm" onClick={onClose}>Close</Button>
        </div>
        {children}
      </div>
    </div>
  );
}

// ---------- Confirm dialog ----------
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
      <div className="fixed bottom-4 right-4 z-[60] flex w-[min(92vw,360px)] flex-col gap-2" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id}
            className={`rounded-xl border px-4 py-3 text-sm shadow-2xl animate-[fadeUp_0.18s_ease-out] ${
              t.kind === "ok"
                ? "border-battix-ok/50 bg-battix-surface text-battix-text"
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
