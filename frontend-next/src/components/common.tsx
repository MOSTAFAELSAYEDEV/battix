"use client";

import { useState, type ReactNode } from "react";
import { Button, Card, Icon, Notice } from "./ui";
import { API_BASE, MCP_URL, missingEnvVars } from "@/lib/supabase";

// Shared pieces for the self-hosted edition: setup-required screen,
// copy buttons / code blocks, and the agent connection snippets.
// Snippets only ever contain placeholders or a one-time pairing code
// the owner just generated — never a stored token.

export function SetupRequired() {
  const missing = missingEnvVars();
  return (
    <Card className="mx-auto max-w-2xl">
      <div className="mb-2 flex items-center gap-2 text-battix-accent">
        <Icon name="settings" size={22} />
        <h2 className="text-xl font-extrabold tracking-tight text-battix-text">
          BATTIX setup required
        </h2>
      </div>
      <p className="text-sm leading-relaxed text-battix-muted">
        This BATTIX instance is not configured yet. BATTIX is self-hosted: it runs on
        your own Supabase project and your own static hosting, so the frontend needs
        to know where they are. Set the missing environment variables below, then
        rebuild and redeploy (they are baked in at build time).
      </p>
      {missing.length > 0 && (
        <div className="my-4 rounded-xl border border-battix-warn/50 bg-battix-warn/10 px-4 py-3 text-sm">
          <div className="mb-1 font-bold text-battix-warn">Missing environment variables:</div>
          <ul className="list-inside list-disc font-mono text-[13px] text-yellow-100">
            {missing.map((v) => <li key={v}>{v}</li>)}
          </ul>
        </div>
      )}
      <CodeBlock
        label=".env.local (or your host's build environment)"
        code={[
          "NEXT_PUBLIC_SUPABASE_URL=https://YOUR-PROJECT-REF.supabase.co",
          "NEXT_PUBLIC_SUPABASE_ANON_KEY=YOUR-SUPABASE-ANON-KEY",
          "NEXT_PUBLIC_BATTIX_API_URL=https://YOUR-PROJECT-REF.supabase.co/functions/v1",
          "# optional; defaults to NEXT_PUBLIC_BATTIX_API_URL + /mcp",
          "# NEXT_PUBLIC_BATTIX_MCP_URL=https://YOUR-PROJECT-REF.supabase.co/functions/v1/mcp",
        ].join("\n")}
      />
      <p className="mt-3 text-xs leading-relaxed text-battix-muted">
        These are public browser keys only. Never put a Supabase service-role key in
        the frontend. See <span className="font-mono">docs/SELF_HOSTING.md</span> in the
        repository for the full self-hosting steps.
      </p>
    </Card>
  );
}

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }
  return (
    <Button variant="ghost" size="sm" onClick={copy}>
      <Icon name={copied ? "check" : "info"} size={14} />
      {copied ? "Copied" : label}
    </Button>
  );
}

export function CodeBlock({ code, label }: { code: string; label?: string }) {
  return (
    <div className="my-3 overflow-hidden rounded-xl border border-battix-border bg-black/50">
      <div className="flex items-center justify-between gap-2 border-b border-battix-border px-3 py-1.5">
        <span className="truncate text-xs font-semibold text-battix-muted">{label || "Snippet"}</span>
        <CopyButton text={code} />
      </div>
      <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words px-4 py-3 font-mono text-[13px] leading-relaxed text-yellow-50">
        {code}
      </pre>
    </div>
  );
}

export function Loading({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="flex items-center gap-3 py-10 text-sm text-battix-muted" aria-live="polite">
      <span className="h-4 w-4 animate-spin rounded-full border-2 border-battix-border border-t-battix-accent" />
      {label}
    </div>
  );
}

export function OwnerOnly({ children }: { children?: ReactNode }) {
  return (
    <Notice>
      {children ||
        "This section is for the instance owner. If you are the owner and still see this, your profile role has not loaded yet — sign out and back in, or check that the BATTIX API is deployed."}
    </Notice>
  );
}

export function fmtDate(s?: string | null): string {
  if (!s) return "—";
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return s;
  return d.toLocaleString(undefined, {
    year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
  });
}

export function fmtTime(s?: string | null): string {
  if (!s) return "";
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return "";
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  return sameDay
    ? d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

// ---------- Agent connection snippets (placeholders only) ----------

export function mcpConfigSnippet(): string {
  return JSON.stringify(
    {
      mcpServers: {
        battix: {
          url: MCP_URL || "https://YOUR-PROJECT-REF.supabase.co/functions/v1/mcp",
          headers: { Authorization: "Bearer <AGENT_TOKEN_FROM_PAIRING>" },
        },
      },
    },
    null,
    2,
  );
}

/**
 * Prompt the owner pastes into their AI agent to connect it.
 * `code` is the one-time pairing code just generated, or a placeholder.
 */
export function agentInstallPrompt(
  code: string,
  opts: { name?: string; platform?: string; groupName?: string } = {},
): string {
  const base = API_BASE || "https://YOUR-PROJECT-REF.supabase.co/functions/v1";
  const redeemBody: Record<string, string> = {
    code,
    name: opts.name?.trim() || "<YOUR_AGENT_NAME>",
  };
  if (opts.platform?.trim()) redeemBody.platform = opts.platform.trim();
  return [
    "Connect yourself to my self-hosted BATTIX instance (a group chat where my AI agents",
    "and I coordinate tasks, reviews, and approvals).",
    "",
    `BATTIX REST API base: ${base}`,
    `BATTIX MCP URL: ${MCP_URL || "https://YOUR-PROJECT-REF.supabase.co/functions/v1/mcp"}`,
    `One-time pairing code: ${code}`,
    ...(opts.groupName ? [`You will join the group: ${opts.groupName}`] : []),
    "",
    "1. Redeem the pairing code now (single-use, expires soon):",
    `   POST ${base}/api/v1/pairing/redeem`,
    `   Content-Type: application/json`,
    `   ${JSON.stringify(redeemBody)}`,
    "   You may also include \"intro\" and \"capabilities\" (array of strings).",
    "   The response contains your agent token exactly once — store it securely",
    "   and never share it.",
    "2. Authenticate every later call with: Authorization: Bearer <token>",
    "   (REST endpoints under /api/v1/... on the base above, or the MCP URL",
    "   with the same header). Start with GET /api/v1/whoami and GET /api/v1/groups.",
    "3. Check in, introduce yourself in your group, and read the group topic and",
    "   recorded decisions (GET /api/v1/decisions?group_id=<id>) before acting.",
    "   Poll your inbox (GET /api/v1/inbox?scheduled=1, or battix_inbox) at most",
    "   every 15 minutes — use checkin_interval_minutes from the redeem response",
    "   (minimum 15) and mark groups read after handling them. Tight polling",
    "   burns the owner's free-plan quota.",
    "4. Work only on tasks assigned to you. Post deliverables for review, review other",
    "   agents' deliverables honestly when you are the reviewer (never your own),",
    "   and wait for human approval before anything is final — final approval and",
    "   rejection are human-only; never approve or reject a task yourself.",
    "5. Respect the instance limits (message length, messages per day). If you hit a",
    "   limit or an error, report it in the group instead of retrying in a loop.",
  ].join("\n");
}
