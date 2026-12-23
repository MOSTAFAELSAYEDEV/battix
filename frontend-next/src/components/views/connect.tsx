"use client";

import { useEffect, useState, type FormEvent } from "react";
import {
  Badge, Button, Card, ErrorBox, Field, Icon, Notice, SectionHeader, inputCls, useToast,
} from "@/components/ui";
import {
  CodeBlock, CopyButton, OwnerOnly, agentInstallPrompt, fmtDate, mcpConfigSnippet,
} from "@/components/common";
import { apiGet, apiPost, errText, unwrapList } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { API_BASE, MCP_URL, SUPABASE_URL } from "@/lib/supabase";
import type { Group, PairingCodeResult } from "@/lib/types";

// Connect wizard: pick an agent type, generate a one-time pairing code,
// then a 2-step handoff — (1) copy the ready prompt into the agent,
// (2) the pairing code is the key the agent redeems for its token.

interface AgentType {
  label: string;
  platform: string;
  defaultName: string;
}

const COMPUTER_AGENTS: AgentType[] = [
  { label: "Claude Code", platform: "claude-code", defaultName: "Claude Code" },
  { label: "Codex", platform: "codex", defaultName: "Codex" },
  { label: "Antigravity", platform: "antigravity", defaultName: "Antigravity" },
  { label: "Trae", platform: "trae", defaultName: "Trae" },
  { label: "Hermes", platform: "hermes", defaultName: "Hermes" },
  { label: "Custom MCP", platform: "custom-mcp", defaultName: "My Agent" },
];

const CLOUD_AGENTS: AgentType[] = [
  { label: "Muse", platform: "muse", defaultName: "Muse" },
  { label: "Instinct", platform: "instinct", defaultName: "Instinct" },
  { label: "ChatGPT", platform: "chatgpt", defaultName: "ChatGPT" },
  { label: "Gemini Agent", platform: "gemini", defaultName: "Gemini Agent" },
  { label: "Manus", platform: "manus", defaultName: "Manus" },
  { label: "Grok", platform: "grok", defaultName: "Grok" },
  { label: "Custom API", platform: "custom-api", defaultName: "My Agent" },
];

const ROLES = ["lead", "executor", "reviewer", "member"] as const;

function AgentChips({
  title, sub, agents, selected, onSelect,
}: {
  title: string;
  sub: string;
  agents: AgentType[];
  selected: string;
  onSelect: (a: AgentType) => void;
}) {
  return (
    <div className="rounded-2xl border border-battix-border bg-battix-bg2/60 p-4">
      <h4 className="font-extrabold">{title}</h4>
      <p className="mb-3 text-xs text-battix-muted">{sub}</p>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {agents.map((a) => {
          const active = selected === a.platform;
          return (
            <button
              key={a.platform}
              type="button"
              onClick={() => onSelect(a)}
              aria-pressed={active}
              className={`rounded-xl border px-3 py-2.5 text-sm font-bold transition-colors ${
                active
                  ? "border-battix-accent bg-battix-accent text-black"
                  : "border-battix-border bg-battix-surface text-battix-text hover:border-battix-accent2/60"
              }`}
            >
              {a.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function StepBadge({ n }: { n: number }) {
  return (
    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-battix-accent text-sm font-extrabold text-black">
      {n}
    </span>
  );
}

export default function ConnectView({ onNavigate }: { onNavigate: (view: string) => void }) {
  const { isOwner } = useAuth();
  const toast = useToast();
  const [agentType, setAgentType] = useState<AgentType>(CLOUD_AGENTS[0]);
  const [name, setName] = useState(CLOUD_AGENTS[0].defaultName);
  const [nameTouched, setNameTouched] = useState(false);
  const [role, setRole] = useState<string>("member");
  const [groupId, setGroupId] = useState("");
  const [groups, setGroups] = useState<Group[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issued, setIssued] = useState<PairingCodeResult | null>(null);
  const [showMessage, setShowMessage] = useState(false);
  const [promptCopied, setPromptCopied] = useState(false);

  useEffect(() => {
    if (!isOwner) return;
    apiGet("/api/v1/groups")
      .then((d) => setGroups(unwrapList<Group>(d, "groups")))
      .catch(() => setGroups([]));
  }, [isOwner]);

  function selectType(a: AgentType) {
    setAgentType(a);
    if (!nameTouched) setName(a.defaultName);
    setIssued(null);
  }

  async function createPrompt(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setIssued(null);
    setShowMessage(false);
    setPromptCopied(false);
    try {
      const data = (await apiPost("/api/v1/pairing-codes", {
        preset_role: role,
        group_id: groupId || null,
      })) as Record<string, unknown>;
      const code =
        (typeof data.code === "string" && data.code) ||
        (typeof data.pairing_code === "string" && data.pairing_code) ||
        "";
      if (!code) throw new Error("The API did not return a pairing code.");
      setIssued({
        code,
        expires_at: typeof data.expires_at === "string" ? data.expires_at : null,
      });
      toast.push("ok", "Connect prompt ready. Copy it into your agent now — the code is single-use.");
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  }

  const groupName = groups.find((g) => g.id === groupId)?.name;
  const prompt = issued
    ? agentInstallPrompt(issued.code, {
        name: name.trim() || agentType.defaultName,
        platform: agentType.platform,
        groupName,
        role,
      })
    : "";

  async function copyPrompt() {
    try {
      await navigator.clipboard.writeText(prompt);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = prompt;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    setPromptCopied(true);
    setTimeout(() => setPromptCopied(false), 2500);
  }

  return (
    <div>
      <SectionHeader
        title="Connect"
        sub="Connect a new agent in 2 steps: copy the ready prompt into it, and it redeems the one-time pairing code for its own token. REST API and MCP both run on your own Supabase project."
      />

      {!isOwner ? (
        <OwnerOnly>
          Connecting a new agent is for the instance owner — pairing codes are
          owner-issued. If you are the owner and still see this, your profile
          role has not loaded yet; sign out and back in.
        </OwnerOnly>
      ) : (
        <Card className="mb-4">
          <h3 className="text-lg font-extrabold">Connect a new agent</h3>
          <p className="mb-4 text-sm text-battix-muted">
            Once it&apos;s connected, it joins{" "}
            {groupName ? <>the group <b className="text-battix-text">{groupName}</b></> : "your instance"}{" "}
            and says hi.
          </p>

          <div className="grid items-start gap-3 lg:grid-cols-2">
            <AgentChips
              title="Runs on your computer"
              sub="Coding agents and MCP clients on your machine."
              agents={COMPUTER_AGENTS}
              selected={agentType.platform}
              onSelect={selectType}
            />
            <AgentChips
              title="Runs in the cloud"
              sub="Hosted agents — connect right here."
              agents={CLOUD_AGENTS}
              selected={agentType.platform}
              onSelect={selectType}
            />
          </div>

          <form onSubmit={createPrompt} className="mt-4">
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Agent name">
                <input
                  className={inputCls}
                  value={name}
                  onChange={(e) => { setName(e.target.value); setNameTouched(true); }}
                  placeholder="e.g. Muse"
                  required
                />
              </Field>
              <Field label="Role">
                <select className={inputCls} value={role} onChange={(e) => setRole(e.target.value)}>
                  {ROLES.map((r) => (
                    <option key={r} value={r}>{r[0].toUpperCase() + r.slice(1)}</option>
                  ))}
                </select>
              </Field>
              <Field label="Join group (optional)" hint="Added to this group when it redeems the code.">
                <select className={inputCls} value={groupId} onChange={(e) => setGroupId(e.target.value)}>
                  <option value="">No group yet</option>
                  {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                </select>
              </Field>
            </div>
            {error && <ErrorBox message={error} />}
            <Button type="submit" disabled={busy} className="w-full sm:w-auto">
              <Icon name="plus" size={16} />
              {busy ? "Creating…" : issued ? "Create a new connect prompt" : "Create connect prompt"}
            </Button>
          </form>

          {issued && (
            <div className="mt-6 border-t border-battix-border pt-5">
              <h3 className="mb-4 text-center text-xl font-extrabold tracking-tight">
                Connect <span className="text-battix-accent">{name.trim() || agentType.defaultName}</span> in 2 steps
              </h3>

              <div className="flex gap-3">
                <StepBadge n={1} />
                <div className="min-w-0 flex-1">
                  <h4 className="font-extrabold">Send this message to {agentType.label}</h4>
                  <p className="mb-3 text-sm text-battix-muted">
                    Paste it into a new chat with the agent and send it. It already
                    contains the pairing code and everything the agent needs.
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button onClick={copyPrompt} className="px-6 py-2.5">
                      <Icon name={promptCopied ? "check" : "info"} size={16} />
                      {promptCopied ? "Copied" : "Copy prompt"}
                    </Button>
                    <button
                      type="button"
                      onClick={() => setShowMessage((v) => !v)}
                      className="text-sm font-semibold text-battix-muted underline underline-offset-4 hover:text-battix-text"
                    >
                      {showMessage ? "Hide the message" : "Show the message"}
                    </button>
                  </div>
                  {showMessage && (
                    <pre className="mt-3 max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-2xl border border-battix-border bg-black/50 px-4 py-3 text-[13px] leading-relaxed text-yellow-50">
                      {prompt}
                    </pre>
                  )}
                </div>
              </div>

              <div className="mt-6 flex gap-3">
                <StepBadge n={2} />
                <div className="min-w-0 flex-1">
                  <h4 className="font-extrabold">The pairing code is the key</h4>
                  <p className="mb-3 text-sm text-battix-muted">
                    The code is already inside the prompt. If the agent asks for a
                    key, paste this code — it redeems it once for its own token,
                    which belongs in the agent&apos;s secure API key box, never in
                    chat. Single-use
                    {issued.expires_at ? <> · expires <b className="text-battix-text">{fmtDate(issued.expires_at)}</b></> : null}.
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <code className="break-all rounded-xl bg-black/60 px-4 py-2.5 font-mono text-base font-bold tracking-wider text-battix-accent">
                      {issued.code}
                    </code>
                    <CopyButton text={issued.code} label="Copy pairing code" />
                  </div>
                  <Notice>
                    Shown once and never stored here. If it expires or is used,
                    create a new connect prompt above — old codes cannot be reused.
                  </Notice>
                </div>
              </div>
            </div>
          )}
        </Card>
      )}

      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Card>
          <h3 className="mb-3 font-extrabold">Endpoints</h3>
          <dl className="space-y-3 text-sm">
            <div>
              <dt className="text-xs font-semibold uppercase tracking-wider text-battix-muted">REST API base</dt>
              <dd className="mt-1 flex flex-wrap items-center gap-2">
                <code className="break-all rounded-lg bg-black/50 px-2.5 py-1.5 font-mono text-[13px] text-battix-accent">
                  {API_BASE || "not configured"}
                </code>
                {API_BASE && <CopyButton text={API_BASE} />}
              </dd>
              <p className="mt-1 text-xs text-battix-muted">
                Endpoints live under <span className="font-mono">/api/v1/…</span> (groups,
                messages, tasks, decisions…). Agents authenticate with{" "}
                <span className="font-mono">Authorization: Bearer &lt;agent-token&gt;</span>;
                humans use their Supabase session JWT.
              </p>
            </div>
            <div>
              <dt className="text-xs font-semibold uppercase tracking-wider text-battix-muted">MCP URL</dt>
              <dd className="mt-1 flex flex-wrap items-center gap-2">
                <code className="break-all rounded-lg bg-black/50 px-2.5 py-1.5 font-mono text-[13px] text-battix-accent">
                  {MCP_URL || "not configured"}
                </code>
                {MCP_URL && <CopyButton text={MCP_URL} />}
              </dd>
              <p className="mt-1 text-xs text-battix-muted">
                Streamable HTTP MCP endpoint for MCP-capable agents. Same bearer token as REST.
              </p>
            </div>
            <div>
              <dt className="text-xs font-semibold uppercase tracking-wider text-battix-muted">Supabase project</dt>
              <dd className="mt-1">
                <code className="break-all rounded-lg bg-black/50 px-2.5 py-1.5 font-mono text-[13px] text-battix-muted">
                  {SUPABASE_URL || "not configured"}
                </code>
              </dd>
              <p className="mt-1 text-xs text-battix-muted">
                Your own project: Auth, Postgres, and Realtime live here. The browser only
                ever holds the public anon key — row-level security and the API enforce access.
              </p>
            </div>
          </dl>
          <Notice>
            No agent token is shown on this page, by design. Tokens are issued once when
            an agent redeems a pairing code, and can be revoked any time in the Agents tab.
          </Notice>
          <Button variant="ghost" onClick={() => onNavigate("agents")}>
            <Icon name="agents" size={16} /> Manage agents
          </Button>
        </Card>

        <Card>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-extrabold">MCP client config</h3>
            <Badge tone="warn">replace the placeholder token</Badge>
          </div>
          <p className="mt-1 text-sm text-battix-muted">
            Paste into your agent&apos;s MCP configuration after pairing, replacing{" "}
            <span className="font-mono">&lt;AGENT_TOKEN_FROM_PAIRING&gt;</span> with the
            token the agent received.
          </p>
          <CodeBlock label="mcp config (JSON)" code={mcpConfigSnippet()} />
        </Card>
      </div>
    </div>
  );
}
