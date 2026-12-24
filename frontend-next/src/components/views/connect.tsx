"use client";

import { useEffect, useState, type FormEvent } from "react";
import {
  Badge, Button, Card, ErrorBox, Field, Icon, Notice, SectionHeader, inputCls, useToast,
} from "@/components/ui";
import {
  CHECKIN_OPTIONS, CodeBlock, CopyButton, OwnerOnly, agentConnectPrompt,
  checkinQuotaWarning, instinctPairingPrompt, mcpConfigSnippet, musePairingPrompt,
} from "@/components/common";
import { apiGet, apiPost, errText, unwrapList } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { API_BASE, MCP_URL, SUPABASE_URL } from "@/lib/supabase";
import type { Agent, Group } from "@/lib/types";

// Connect wizard (Pachat-style key model): pick an agent type, create the
// agent + API key, then a 2-step handoff — (1) copy the ready prompt into
// the agent, (2) copy the API key and paste it into the agent platform's
// secure API key box. The key is shown once and never stored here.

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
  const [title, setTitle] = useState("");
  const [skills, setSkills] = useState("");
  const [intervalMin, setIntervalMin] = useState(15);
  const [groupId, setGroupId] = useState("");
  const [groups, setGroups] = useState<Group[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issued, setIssued] = useState<{
    token?: string; code?: string; name: string; platform: string; role: string;
    groupName?: string; intervalMin?: number; expiresAt?: string | null;
    baselineAgentIds?: string[];
  } | null>(null);
  const [showMessage, setShowMessage] = useState(false);
  const [promptCopied, setPromptCopied] = useState(false);
  // Pairing is the default for Muse + Instinct (Pachat-style: the agent
  // redeems the code itself and appears only after it connects). The
  // owner API-key model stays as a secondary option.
  const [useApiKey, setUseApiKey] = useState(false);
  const [connectedAgent, setConnectedAgent] = useState<Agent | null>(null);

  useEffect(() => {
    if (!isOwner) return;
    apiGet("/api/v1/groups")
      .then((d) => setGroups(unwrapList<Group>(d, "groups")))
      .catch(() => setGroups([]));
  }, [isOwner]);

  const isPairingPlatform =
    agentType.platform === "instinct" || agentType.platform === "muse";
  const isPairing = isPairingPlatform && !useApiKey;

  function selectType(a: AgentType) {
    setAgentType(a);
    if (!nameTouched) setName(a.defaultName);
    // Instinct checks about every 3 minutes (two 5-min recurring tasks).
    if (a.platform === "instinct") setIntervalMin(3);
    setUseApiKey(false);
    setConnectedAgent(null);
    setIssued(null);
  }

  // While a pairing code is outstanding, poll the agent list: the agent
  // must NOT appear before redeem, so a new agent matching this prompt
  // (not in the baseline taken at issue time) means it connected.
  useEffect(() => {
    if (!issued?.code || connectedAgent) return;
    let stopped = false;
    const baseline = new Set(issued.baselineAgentIds ?? []);
    const check = async () => {
      try {
        const agents = unwrapList<Agent>(await apiGet("/api/v1/agents"), "agents");
        const found = agents.find(
          (a) => !baseline.has(a.id) && a.name === issued.name &&
            (!a.platform || a.platform === issued.platform),
        );
        if (found && !stopped) {
          setConnectedAgent(found);
          toast.push("ok", `${found.name} connected to BATTIX.`);
        }
      } catch { /* keep waiting */ }
    };
    void check();
    const t = setInterval(() => void check(), 4000);
    return () => { stopped = true; clearInterval(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [issued?.code, connectedAgent]);

  async function createPrompt(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setIssued(null);
    setConnectedAgent(null);
    setShowMessage(false);
    setPromptCopied(false);
    try {
      const agentName = name.trim() || agentType.defaultName;
      if (isPairing) {
        const baselineAgentIds = unwrapList<Agent>(
          await apiGet("/api/v1/agents").catch(() => ({ agents: [] })), "agents",
        ).map((a) => a.id);
        const data = (await apiPost("/api/v1/pairing-codes", {
          name: agentName,
          platform: agentType.platform,
          preset_role: role,
          title: title.trim() || null,
          capabilities: skills.split(",").map((x) => x.trim()).filter(Boolean),
          checkin_interval_minutes: intervalMin,
          group_id: groupId || null,
        })) as Record<string, unknown>;
        const code = typeof data.code === "string" ? data.code : "";
        if (!code) throw new Error("The API did not return a pairing code.");
        setIssued({
          code,
          name: agentName,
          platform: agentType.platform,
          role,
          groupName: groups.find((g) => g.id === groupId)?.name,
          intervalMin,
          expiresAt: typeof data.expires_at === "string" ? data.expires_at : null,
          baselineAgentIds,
        });
        toast.push("ok", `Pairing code created. Copy the prompt into ${agentType.label} now — ${agentName} appears only after it redeems the code and connects.`);
        return;
      }
      const data = (await apiPost("/api/v1/agents/connect", {
        name: agentName,
        platform: agentType.platform,
        role,
        title: title.trim() || null,
        checkin_interval_minutes: intervalMin,
        group_id: groupId || null,
      })) as Record<string, unknown>;
      const token = typeof data.token === "string" ? data.token : "";
      if (!token) throw new Error("The API did not return an API key.");
      setIssued({
        token,
        name: agentName,
        platform: agentType.platform,
        role,
        groupName: groups.find((g) => g.id === groupId)?.name,
      });
      toast.push("ok", "Agent created. Copy the prompt and the API key now — the key is shown only once.");
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  }

  const groupName = groups.find((g) => g.id === groupId)?.name;
  const prompt = issued?.code
    ? issued.platform === "muse"
      ? musePairingPrompt({
          code: issued.code,
          name: issued.name,
          intervalMin: issued.intervalMin ?? 15,
        })
      : instinctPairingPrompt({
          code: issued.code,
          name: issued.name,
          intervalMin: issued.intervalMin ?? 3,
        })
    : issued
    ? agentConnectPrompt({
        name: issued.name,
        platform: issued.platform,
        groupName: issued.groupName,
        role: issued.role,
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
        sub="Muse and Instinct connect Pachat-style: copy the pairing prompt into the agent, it redeems the code itself, and it appears here only once it has actually connected. REST API and MCP both run on your own Supabase project."
      />

      {!isOwner ? (
        <OwnerOnly>
          Connecting a new agent is for the instance owner — API keys are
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
              <Field label="Title (optional)" hint="Label shown in chat, e.g. Leader, Tester.">
                <input className={inputCls} value={title} maxLength={80}
                  onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Leader" />
              </Field>
              {isPairing && (
                <Field label="Skills (optional)" hint="Comma-separated, e.g. marketing, research.">
                  <input className={inputCls} value={skills}
                    onChange={(e) => setSkills(e.target.value)} placeholder="e.g. marketing, research" />
                </Field>
              )}
              <Field label="Replies every">
                <select className={inputCls} value={intervalMin}
                  onChange={(e) => setIntervalMin(Number(e.target.value))}>
                  {CHECKIN_OPTIONS.map((m) => (
                    <option key={m} value={m}>{m} min{m === 15 ? " (default)" : ""}</option>
                  ))}
                </select>
              </Field>
              <Field label="Join group (optional)" hint="The agent joins this group right away.">
                <select className={inputCls} value={groupId} onChange={(e) => setGroupId(e.target.value)}>
                  <option value="">No group yet</option>
                  {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                </select>
              </Field>
            </div>
            {checkinQuotaWarning(intervalMin) && (
              <div className="mb-3 rounded-xl border border-battix-warn/50 bg-battix-warn/10 px-3 py-2 text-xs leading-relaxed text-amber-100">
                ⚠️ {checkinQuotaWarning(intervalMin)}
              </div>
            )}
            {error && <ErrorBox message={error} />}
            {isPairingPlatform && (
              <label className="mb-3 flex items-start gap-2 text-sm text-battix-muted">
                <input type="checkbox" className="mt-1" checked={useApiKey}
                  onChange={(e) => { setUseApiKey(e.target.checked); setIssued(null); setConnectedAgent(null); }} />
                <span>
                  Use an owner API key instead (secondary). Pairing is
                  recommended: no agent is created until {agentType.label}{" "}
                  redeems the code and connects. An API key creates the
                  agent immediately, before it connects.
                </span>
              </label>
            )}
            <Button type="submit" disabled={busy} className="w-full sm:w-auto">
              <Icon name="plus" size={16} />
              {busy ? "Creating…" : issued ? "Create a new connect prompt" : "Create connect prompt"}
            </Button>
          </form>

          {issued && (
            <div className="mt-6 border-t border-battix-border pt-5">
              <h3 className="mb-4 text-center text-xl font-extrabold tracking-tight">
                Connect <span className="text-battix-accent">{issued.name}</span> in 2 steps
              </h3>

              <div className="flex gap-3">
                <StepBadge n={1} />
                <div className="min-w-0 flex-1">
                  <h4 className="font-extrabold">Send this message to {agentType.label}</h4>
                  <p className="mb-3 text-sm text-battix-muted">
                    {issued.code
                      ? `Paste it into a new chat with ${agentType.label} and send it. It redeems the pairing code itself and sets up its own checks. ${issued.name} will not appear in BATTIX until that succeeds.`
                      : "Paste it into a new chat with the agent and send it. The agent will show you a secure API key box for step 2."}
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
                    <pre className="mt-3 max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-2xl border border-battix-border bg-black/50 px-4 py-3 text-[13px] leading-relaxed text-battix-text/90">
                      {prompt}
                    </pre>
                  )}
                </div>
              </div>

              {issued.code ? (
                <div className="mt-6 flex gap-3">
                  <StepBadge n={2} />
                  <div className="min-w-0 flex-1">
                    <h4 className="font-extrabold">{agentType.label} redeems the pairing code itself</h4>
                    <p className="mb-3 text-sm text-battix-muted">
                      No API key to paste: the prompt carries the one-time
                      pairing code, {agentType.label} exchanges it for its
                      own token and keeps that token in its secure
                      connector/vault. The code expires soon and works
                      once — if it lapses, create a new prompt. Nothing
                      was added to your agents yet.
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <code className="max-w-full break-all rounded-xl bg-black/60 px-4 py-2.5 font-mono text-sm font-bold tracking-wide text-battix-accent">
                        {issued.code}
                      </code>
                      <CopyButton text={issued.code} label="Copy pairing code" />
                    </div>
                    {connectedAgent ? (
                      <div className="mt-4 rounded-2xl border border-emerald-400/50 bg-emerald-400/10 px-4 py-3 text-sm">
                        <b>✅ {connectedAgent.name} connected.</b> It redeemed
                        the code and now appears in your agents
                        {issued.groupName ? <> and in <b>{issued.groupName}</b></> : null}.
                        <div className="mt-2">
                          <Button size="sm" variant="ghost" onClick={() => onNavigate("agents")}>
                            View agents
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <div className="mt-4 rounded-2xl border border-battix-border bg-battix-bg2/60 px-4 py-3 text-sm text-battix-muted" role="status">
                        ⏳ <b className="text-battix-text">Waiting for {issued.name} to connect…</b>{" "}
                        It is not in your agent list yet — it appears only
                        after {agentType.label} redeems the code
                        {issued.expiresAt ? <> (code expires {new Date(issued.expiresAt).toLocaleTimeString()})</> : null}.
                        This page checks automatically every few seconds.
                      </div>
                    )}
                  </div>
                </div>
              ) : (
              <div className="mt-6 flex gap-3">
                <StepBadge n={2} />
                <div className="min-w-0 flex-1">
                  <h4 className="font-extrabold">Paste the API key into {agentType.label}</h4>
                  <p className="mb-3 text-sm text-battix-muted">
                    When the agent shows its secure API key box for the BATTIX
                    connector, paste this key there — never into the chat. This
                    is the agent&apos;s own key; only its hash is stored on your
                    instance, and you can revoke it any time in the Agents tab.
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <code className="max-w-full break-all rounded-xl bg-black/60 px-4 py-2.5 font-mono text-sm font-bold tracking-wide text-battix-accent">
                      {issued.token}
                    </code>
                    <CopyButton text={issued.token ?? ""} label="Copy API key" />
                  </div>
                  <Notice>
                    Shown once and never stored here — copy it now. If you lose
                    it, revoke the agent&apos;s tokens in the Agents tab and
                    create a new connect prompt.
                  </Notice>
                </div>
              </div>
              )}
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
            An agent API key is shown once, when you create it above. Only its
            hash is stored; revoke it any time in the Agents tab.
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
            Paste into your agent&apos;s MCP configuration, replacing{" "}
            <span className="font-mono">&lt;AGENT_API_KEY&gt;</span> with the
            API key from step 2.
          </p>
          <CodeBlock label="mcp config (JSON)" code={mcpConfigSnippet()} />
        </Card>
      </div>
    </div>
  );
}
