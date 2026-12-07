"use client";

import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from "react";

// ---------- BATTIX design system ----------
// Dark near-black / charcoal / gold identity. Every view is built from these
// primitives so spacing, typography, and hierarchy stay consistent.

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <div className={`rounded-2xl border border-battix-border bg-battix-surface p-5 shadow-[0_1px_0_rgba(255,255,255,0.02)_inset,0_12px_32px_-16px_rgba(0,0,0,0.7)] ${className}`}>
      {children}
    </div>
  );
}

export function Button({
  children, onClick, type = "button", variant = "primary", disabled, className = "",
}: {
  children: ReactNode; onClick?: () => void; type?: "button" | "submit";
  variant?: "primary" | "ghost" | "danger"; disabled?: boolean; className?: string;
}) {
  const base = "inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2 text-sm font-bold transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed";
  const styles =
    variant === "primary"
      ? "bg-battix-accent text-black hover:bg-battix-accent2 shadow-[0_6px_20px_-6px_rgba(245,197,24,0.55)]"
      : variant === "danger"
        ? "bg-transparent text-battix-bad border border-battix-bad/60 hover:bg-battix-bad/10"
        : "bg-transparent text-battix-text border border-battix-border hover:bg-battix-surface hover:border-battix-accent2/50";
  return (
    <button type={type} onClick={onClick} disabled={disabled} className={`${base} ${styles} ${className}`}>
      {children}
    </button>
  );
}

export function Badge({ children, tone = "" }: { children: ReactNode; tone?: "ok" | "bad" | "warn" | "demo" | "gold" | "" }) {
  const color =
    tone === "ok" ? "text-battix-ok border-battix-ok/40 bg-battix-ok/10"
    : tone === "bad" ? "text-battix-bad border-battix-bad/40 bg-battix-bad/10"
    : tone === "warn" ? "text-battix-warn border-battix-warn/40 bg-battix-warn/10"
    : tone === "demo" ? "text-battix-accent border-battix-accent2/60 bg-battix-accent/10"
    : tone === "gold" ? "text-battix-accent border-battix-accent2/60 bg-battix-accent/10"
    : "text-battix-muted border-battix-border bg-battix-bg2";
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold tracking-wide ${color}`}>
      {children}
    </span>
  );
}

export function statusTone(status: string): "ok" | "bad" | "warn" | "" {
  if (["completed", "approved", "online", "succeeded"].includes(status)) return "ok";
  if (["failed", "rejected", "error"].includes(status)) return "bad";
  if (status.includes("waiting") || status === "changes_requested" || status === "waiting_for_approval") return "warn";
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

export function Empty({ children, title }: { children: ReactNode; title?: string }) {
  return (
    <div className="rounded-2xl border border-dashed border-battix-border bg-battix-bg2/50 px-6 py-10 text-center">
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
export function StatCard({ label, value, sub }: { label: string; value: number | string; sub?: string }) {
  return (
    <Card className="relative overflow-hidden">
      <div className="absolute inset-x-0 top-0 h-0.5 bg-gradient-to-r from-battix-accent/70 via-battix-accent2/40 to-transparent" />
      <div className="text-sm text-battix-muted">{label}</div>
      <div className="mt-1 text-3xl font-extrabold tracking-tight">{value}</div>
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
