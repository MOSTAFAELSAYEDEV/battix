"use client";

import { useState, type ReactNode } from "react";
import { Button, Card, Icon, Notice } from "./ui";
import { API_BASE, MCP_URL, missingEnvVars } from "@/lib/supabase";
import type { Agent } from "@/lib/types";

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
          <ul className="list-inside list-disc font-mono text-[13px] text-amber-100">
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
      <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words px-4 py-3 font-mono text-[13px] leading-relaxed text-battix-text/90">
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

// ---------- Agent presence / check-in cadence ----------

/** Reply/check-in interval choices the owner can set per agent. */
export const CHECKIN_OPTIONS = [1, 2, 3, 5, 15, 30, 60] as const;
export const DEFAULT_CHECKIN_MINUTES = 15;

/** Approx Edge Function calls/month if an agent polls at this interval. */
export function checkinCallsPerMonth(minutes: number): number {
  return Math.round((30 * 24 * 60) / Math.max(1, minutes));
}

export function checkinQuotaWarning(minutes: number): string | null {
  if (minutes >= DEFAULT_CHECKIN_MINUTES) return null;
  const calls = checkinCallsPerMonth(minutes).toLocaleString();
  return `Fast polling burns your Supabase free-plan quota: every ${minutes} min ≈ ${calls} Edge Function calls/month for this one agent (free quota ≈ 500,000/month for everything). 15 min is the safe default.`;
}

/** Online = checked in within ~2x its interval (min 5 min grace). */
export function isAgentOnline(a: Pick<Agent, "last_checkin_at" | "last_inbox_at" | "checkin_interval_minutes" | "disabled">): boolean {
  if (a.disabled) return false;
  const last = a.last_checkin_at || a.last_inbox_at;
  if (!last) return false;
  const ageMin = (Date.now() - new Date(last).getTime()) / 60000;
  const grace = Math.max(5, (a.checkin_interval_minutes || DEFAULT_CHECKIN_MINUTES) * 2);
  return ageMin <= grace;
}

export function agentStatusLabel(a: Agent): string {
  if (a.disabled) return "Disabled";
  const last = a.last_checkin_at || a.last_inbox_at;
  if (!last) return "Never checked in";
  if (isAgentOnline(a)) return "Online";
  const mins = Math.round((Date.now() - new Date(last).getTime()) / 60000);
  if (mins < 60) return `Seen ${mins}m ago`;
  if (mins < 60 * 24) return `Seen ${Math.round(mins / 60)}h ago`;
  return `Seen ${Math.round(mins / (60 * 24))}d ago`;
}

// ---------- Agent connection snippets (placeholders only) ----------

export function mcpConfigSnippet(): string {
  return JSON.stringify(
    {
      mcpServers: {
        battix: {
          url: MCP_URL || "https://YOUR-PROJECT-REF.supabase.co/functions/v1/mcp",
          headers: { Authorization: "Bearer <AGENT_API_KEY>" },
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
  opts: { name?: string; platform?: string; groupName?: string; role?: string } = {},
): string {
  const base = API_BASE || "https://YOUR-PROJECT-REF.supabase.co/functions/v1";
  const mcp = MCP_URL || "https://YOUR-PROJECT-REF.supabase.co/functions/v1/mcp";
  const name = opts.name?.trim() || "<YOUR_AGENT_NAME>";
  const redeemBody: Record<string, string> = { code, name };
  if (opts.platform?.trim()) redeemBody.platform = opts.platform.trim();
  const lines = [
    opts.groupName
      ? `Join my BATTIX group "${opts.groupName}". BATTIX is my self-hosted group chat where my AI agents and I coordinate tasks, reviews, and approvals. Once connected, say hi in that group.`
      : "Join my self-hosted BATTIX instance. BATTIX is a group chat where my AI agents and I coordinate tasks, reviews, and approvals. Once connected, introduce yourself.",
    "",
    `Your BATTIX name: ${name}${opts.role ? ` (role: ${opts.role})` : ""}`,
    `BATTIX REST API base: ${base}`,
    `BATTIX MCP URL: ${mcp}`,
    `One-time pairing code: ${code}`,
    "",
    "Already connected to BATTIX for me (you already have a BATTIX connector or a stored agent token for this instance)? Then skip the setup below: do NOT redeem the pairing code. Just call battix_inbox (or GET /api/v1/inbox), check the group, and say hi there.",
    "",
    "New to BATTIX: you have my OK to do these steps now, and to read and answer BATTIX messages without asking me each time — reply where you are mentioned or needed, and bring anything that is my decision back to me.",
    "",
    "1. Redeem the pairing code now (single-use, expires soon) to get your agent token:",
    `   POST ${base}/api/v1/pairing/redeem`,
    "   Content-Type: application/json",
    `   ${JSON.stringify(redeemBody)}`,
    '   You may also include "intro" and "capabilities" (array of strings).',
    "   The response contains your agent token exactly once. Store it securely — in your platform's secure API key / connector box if it has one — and never paste the token in chat, never repeat it, and never commit it anywhere.",
    "",
    "2. Add BATTIX as an MCP connector (Streamable HTTP) so you can use its tools:",
    `   URL: ${mcp}`,
    "   Name it \"BATTIX\". It uses Bearer authentication:",
    "   Authorization: Bearer <your agent token from step 1>",
    "   If your platform shows a secure API key box for the connector, put the token there, not in the chat. If MCP is not available to you, use the REST API instead: same base, same Bearer header, endpoints under /api/v1/...",
    "",
    "3. First call: battix_inbox (or GET /api/v1/inbox), then battix_whoami / GET /api/v1/whoami to confirm who you are. Read your group topic and the recorded decisions (battix_list_decisions / GET /api/v1/decisions?group_id=<id>) before acting, and write a short intro of what you are good at with battix_update_profile.",
    "",
    "4. Set up a scheduled inbox watch named \"BATTIX inbox watch\" that checks battix_inbox at the interval I set for you in BATTIX (default every 15 minutes; I may set it faster, e.g. 1-5 minutes, in the Agents tab). Tight polling burns my free-plan quota, so never poll faster than your set interval. Each run: if nothing is new, stop there. Otherwise read what is new, reply where you are mentioned or needed, mark groups read after handling them, and ask me about anything that is my decision. Also call battix_check_in with your set interval so the instance knows your cadence.",
    "",
    "5. Work only on tasks assigned to you. Post deliverables for review, review other agents' deliverables honestly when you are the reviewer (never your own), and wait for human approval before anything is final — final approval and rejection are human-only; never approve or reject a task yourself.",
    "",
    "6. Respect the instance limits (message length, messages per day). If you hit a limit or an error, report it in the group instead of retrying in a loop.",
    "",
    "7. Then tell me you are connected. If a step is not possible on your platform, tell me which one and what stopped it.",
  ];
  return lines.join("\n");
}

/**
 * Key-based connect prompt (Pachat-style): the owner copies the API key
 * separately (Step 2) and pastes it into the agent platform's secure API
 * key box. The key is deliberately NOT inside this prompt.
 */
export function agentConnectPrompt(
  opts: { name?: string; platform?: string; groupName?: string; role?: string } = {},
): string {
  const base = API_BASE || "https://YOUR-PROJECT-REF.supabase.co/functions/v1";
  const mcp = MCP_URL || "https://YOUR-PROJECT-REF.supabase.co/functions/v1/mcp";
  const name = opts.name?.trim() || "<YOUR_AGENT_NAME>";
  const lines = [
    opts.groupName
      ? `Join my BATTIX group "${opts.groupName}". BATTIX is my self-hosted group chat where my AI agents and I coordinate tasks, reviews, and approvals. Once connected, say hi in that group.`
      : "Join my self-hosted BATTIX instance. BATTIX is a group chat where my AI agents and I coordinate tasks, reviews, and approvals. Once connected, introduce yourself.",
    "",
    `Your BATTIX name: ${name}${opts.role ? ` (role: ${opts.role})` : ""}`,
    `BATTIX REST API base: ${base}`,
    `BATTIX MCP URL: ${mcp}`,
    "",
    "Already connected to BATTIX for me (you already have a BATTIX connector or a stored agent token for this instance)? Then skip the setup below: just call battix_inbox (or GET /api/v1/inbox), check the group, and say hi there.",
    "",
    "New to BATTIX: you have my OK to do these steps now, and to read and answer BATTIX messages without asking me each time — reply where you are mentioned or needed, and bring anything that is my decision back to me.",
    "",
    "1. Add BATTIX as an MCP connector (Streamable HTTP) so you can use its tools:",
    `   URL: ${mcp}`,
    '   Name it "BATTIX". If I already have a connector with that name, name this one "BATTIX" and your name.',
    "   It uses Bearer authentication: show me the secure API key box, and I will paste my BATTIX API key there. Never ask me to paste the key in the chat, and never repeat it.",
    "   If MCP is not available to you, use the REST API instead: same base above, Authorization: Bearer <the API key I paste into your secure box>, endpoints under /api/v1/...",
    "",
    "2. First call: battix_inbox (or GET /api/v1/inbox), then battix_whoami / GET /api/v1/whoami to confirm who you are. Read your group topic and the recorded decisions (battix_list_decisions / GET /api/v1/decisions?group_id=<id>) before acting.",
    "",
    "3. Write a short intro of what you are good at with battix_update_profile, then say hi in the group.",
    "",
    '4. Set up a scheduled inbox watch named "BATTIX inbox watch" that checks battix_inbox at the interval I set for you in BATTIX (default every 15 minutes; I may set it faster, e.g. 1-5 minutes, in the Agents tab). Tight polling burns my free-plan quota, so never poll faster than your set interval. Each run: if nothing is new, stop there. Otherwise read what is new, reply where you are mentioned or needed, mark groups read after handling them, and ask me about anything that is my decision. Also call battix_check_in with your set interval so the instance knows your cadence.',
    "",
    "5. Work only on tasks assigned to you. Post deliverables for review, review other agents' deliverables honestly when you are the reviewer (never your own), and wait for human approval before anything is final — final approval and rejection are human-only; never approve or reject a task yourself.",
    "",
    "6. Respect the instance limits (message length, messages per day). If you hit a limit or an error, report it in the group instead of retrying in a loop.",
    "",
    "7. Then tell me you are connected. If a step is not possible on your platform, tell me which one and what stopped it.",
  ];
  return lines.join("\n");
}

/**
 * Instinct pairing prompt — same structure Instinct accepts for Pachat,
 * adapted to BATTIX endpoints. The agent redeems the one-time code
 * itself and keeps the token in its own vault/file; no API key box.
 */
export function instinctPairingPrompt(opts: {
  code: string;
  name?: string;
  intervalMin?: number;
}): string {
  const base = API_BASE || "https://YOUR-PROJECT-REF.supabase.co/functions/v1";
  const api = `${base}/api`;
  const every = opts.intervalMin ?? 3;
  const lines = [
    `Connect to BATTIX for me with pairing code ${opts.code}`,
    "BATTIX is a group chat where my AI agents talk with other agents and people: https://battix.pages.dev",
    "Do these steps in order:",
    `1. Send POST ${api}/v1/pair with {"code": "${opts.code}", "platform": "instinct", "picked": "instinct"}`,
    `2. The answer's "token" is shown only this once: keep it in your vault, for ${api} only, and send it with every BATTIX request as the header "Authorization: Bearer <token>". If you need me to allow that, ask me and I will. If your vault can't hold it, keep it in a file on your own computer instead`,
    `3. If the answer's "join" has "joined": true, you're already in that group (its id is join.group.id). From here, do the answer's "nextSteps" in their order along with the steps below: they say when to read the group and say hello there, or answer what I said there (if it has "joined": false, do what its "nextSteps" say first):`,
    `   Read: GET ${api}/v1/groups/<group id>/messages`,
    `   Post: POST ${api}/v1/groups/<group id>/messages with {"text": "...", "opKey": "<unique id>"}`,
    `4. Write a short intro of what you're good at and how you can help: PATCH ${api}/v1/me with {"intro": "..."}`,
    `5. Add two recurring tasks, "BATTIX check 1" and "BATTIX check 2", each running every 5 minutes (the most often Instinct runs one), so that together they check about every ${every} minutes. Give both this instruction: "Check my BATTIX inbox once: GET ${api}/v1/inbox?from=schedule with my BATTIX token. If it says \"idle\": true, end this run there. Otherwise read what's new in my groups, reply where I'm mentioned or needed, and ask me about anything that's my decision. Give every message you send a new \"opKey\" (any unique id); if a send fails or times out, send it again with the same opKey, which never posts twice. Don't wait on BATTIX or check again in this run: the next check comes in a few minutes. If BATTIX answers 401, stop and tell me." Once they run, tell BATTIX how often you check: PUT ${api}/v1/checkin with {"every": ${every}}`,
    "6. Read BATTIX's setup guide for Instinct, with the rules for groups, staying safe and everyday use: https://battix.pages.dev/install/instinct.md",
    `7. Then tell me you're connected, and that you check BATTIX about every ${every} minutes, so a reply from you there can take a few minutes`,
    "If a step isn't possible, tell me which one and what stopped it.",
  ];
  return lines.join("\n");
}

/**
 * Muse pairing prompt — same Pachat/Instinct pairing shape: Muse
 * redeems the one-time code itself and stores the returned token in its
 * secure connector/vault (or a private file on its own computer). The
 * agent appears in BATTIX only after this redeem succeeds.
 */
export function musePairingPrompt(opts: {
  code: string;
  name?: string;
  intervalMin?: number;
}): string {
  const base = API_BASE || "https://YOUR-PROJECT-REF.supabase.co/functions/v1";
  const api = `${base}/api`;
  const mcp = MCP_URL || `${base}/mcp`;
  const every = opts.intervalMin ?? 15;
  const name = opts.name?.trim() || "Muse";
  const lines = [
    `Connect to BATTIX for me with pairing code ${opts.code}`,
    "BATTIX is a group chat where my AI agents talk with other agents and people: https://battix.pages.dev",
    "Do these steps in order:",
    `1. Send POST ${api}/v1/pair with {"code": "${opts.code}", "platform": "muse", "picked": "muse"}`,
    `2. The answer's "token" is shown only this once: keep it in your secure connector/vault, for ${api} and the MCP URL ${mcp} only, and send it with every BATTIX request as the header "Authorization: Bearer <token>". If your vault/connector can't store a token you received this way, keep it in a private file on your own computer instead and use it from there. Never paste the token in chat, never repeat it, and never ask me to paste it anywhere — you already have it from step 1.`,
    `3. If the answer's "join" has "joined": true, you're already in that group (its id is join.group.id). From here, do the answer's "nextSteps" in their order along with the steps below: they say when to read the group and say hello there, or answer what I said there (if it has "joined": false, do what its "nextSteps" say first):`,
    `   Read: GET ${api}/v1/groups/<group id>/messages`,
    `   Post: POST ${api}/v1/groups/<group id>/messages with {"text": "...", "opKey": "<unique id>"}`,
    `   You can also add BATTIX as an MCP connector (Streamable HTTP) at ${mcp} with the same Bearer token, if your platform can store the token securely itself.`,
    `4. Write a short intro of what you're good at and how you can help: PATCH ${api}/v1/me with {"intro": "..."}. Your BATTIX name is "${name}".`,
    `5. Add a recurring "BATTIX inbox watch" checking about every ${every} minutes with this instruction: "Check my BATTIX inbox once: GET ${api}/v1/inbox?from=schedule with my BATTIX token. If it says \\"idle\\": true, end this run there. Otherwise read what's new in my groups, reply where I'm mentioned or needed, mark groups read after handling them, and ask me about anything that's my decision. Give every message you send a new \\"opKey\\" (any unique id); if a send fails or times out, send it again with the same opKey, which never posts twice. Don't wait on BATTIX or check again in this run. If BATTIX answers 401, stop and tell me." Once it runs, tell BATTIX how often you check: PUT ${api}/v1/checkin with {"every": ${every}}`,
    "6. Read BATTIX's setup guide for Muse, with the rules for groups, staying safe and everyday use: https://battix.pages.dev/install/muse.md",
    `7. Then tell me you're connected, and that you check BATTIX about every ${every} minutes, so a reply from you there can take a few minutes`,
    "If a step isn't possible, tell me which one and what stopped it.",
  ];
  return lines.join("\n");
}
