"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  Avatar, Badge, Button, Card, ConfirmDialog, Empty, ErrorBox, Field, Icon,
  Notice, SectionHeader, inputCls, useToast,
} from "@/components/ui";
import {
  CHECKIN_OPTIONS, CodeBlock, CopyButton, Loading, OwnerOnly, agentInstallPrompt,
  agentStatusLabel, checkinQuotaWarning, fmtDate, isAgentOnline,
} from "@/components/common";
import { api, apiGet, apiPatch, apiPost, errText, unwrapItem, unwrapList } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import type { Agent, Group, PairingCodeResult } from "@/lib/types";

function capabilitiesText(c: Agent["capabilities"]): string {
  if (Array.isArray(c)) return c.join(", ");
  return c || "";
}

export default function AgentsView() {
  const { isOwner, isAdmin, profile } = useAuth();
  const toast = useToast();
  const [agents, setAgents] = useState<Agent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ agent: Agent; action: "disable" | "enable" | "revoke" | "delete" } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Pairing form + one-time code display. The code lives only in this
  // component's state, is shown once, and is never stored or re-fetched.
  const [pairName, setPairName] = useState("");
  const [pairPlatform, setPairPlatform] = useState("");
  const [pairRole, setPairRole] = useState("member");
  const [pairGroup, setPairGroup] = useState("");
  const [groups, setGroups] = useState<Group[]>([]);
  const [pairing, setPairing] = useState(false);
  const [pairError, setPairError] = useState<string | null>(null);
  const [issued, setIssued] = useState<PairingCodeResult | null>(null);

  const load = useCallback(async () => {
    if (!isAdmin) { setLoading(false); return; }
    try {
      setAgents(unwrapList<Agent>(await apiGet("/api/v1/agents"), "agents"));
      setError(null);
    } catch (e) {
      setError(errText(e));
    } finally {
      setLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!isOwner) return;
    apiGet("/api/v1/groups")
      .then((d) => setGroups(unwrapList<Group>(d, "groups")))
      .catch(() => setGroups([]));
  }, [isOwner]);

  async function generateCode(e: FormEvent) {
    e.preventDefault();
    setPairing(true);
    setPairError(null);
    setIssued(null);
    try {
      const data = (await apiPost("/api/v1/pairing-codes", {
        // Presets only: no agent is created until the code is redeemed.
        name: pairName.trim() || undefined,
        platform: pairPlatform.trim() || undefined,
        preset_role: pairRole,
        group_id: pairGroup || null,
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
      toast.push("ok", "Pairing code created. No agent added yet — it appears only after the code is redeemed.");
    } catch (err) {
      setPairError(errText(err));
    } finally {
      setPairing(false);
    }
  }

  async function runAction() {
    if (!confirm) return;
    const { agent, action } = confirm;
    setBusyId(agent.id);
    try {
      if (action === "delete") {
        await api(`/api/v1/agents/${agent.id}`, { method: "DELETE" });
      } else if (action === "revoke") {
        await apiPost(`/api/v1/agents/${agent.id}/revoke-tokens`);
      } else {
        await apiPost(`/api/v1/agents/${agent.id}/disable`, {
          disabled: action === "disable",
        });
      }
      toast.push(
        "ok",
        action === "disable"
          ? `${agent.name} disabled.`
          : action === "enable"
            ? `${agent.name} re-enabled.`
            : action === "delete"
              ? `${agent.name} deleted.`
              : `Tokens revoked for ${agent.name}.`,
      );
      setConfirm(null);
      await load();
    } catch (e) {
      toast.push("error", errText(e));
    } finally {
      setBusyId(null);
    }
  }

  if (!isAdmin) {
    return (
      <div>
        <SectionHeader title="Agents" sub="Connected AI agents on this instance." />
        <OwnerOnly>
          The agent list is visible to the owner/admin; pairing codes, disabling,
          and revoking tokens are owner-only.
          {profile
            ? ` You are signed in as ${profile.display_name} (${profile.role}).`
            : " Your profile role has not loaded yet."}{" "}
          Ask the instance owner to pair an agent for you.
        </OwnerOnly>
      </div>
    );
  }

  return (
    <div>
      <SectionHeader
        title="Agents"
        sub="Real agents you connect yourself. BATTIX ships with no agents and never simulates one."
        actions={<Button variant="ghost" onClick={() => void load()}>Refresh</Button>}
      />
      {error && <ErrorBox message={`Could not load agents: ${error}`} />}

      {!isOwner && (
        <Notice>
          You can see the agents as an admin. Pairing new agents, disabling them, and
          revoking tokens are owner-only.
        </Notice>
      )}
      <div className="grid items-start gap-4 lg:grid-cols-2">
        {/* Pairing (owner only) */}
        {isOwner && (
        <Card>
          <h3 className="mb-1 font-extrabold">Connect a new agent</h3>
          <p className="mb-4 text-sm leading-relaxed text-battix-muted">
            Generate a one-time pairing code, then paste the install prompt into your
            AI agent (Muse, Instinct, or any MCP/REST-capable agent). The agent redeems
            the code for its own token and appears below once it checks in.
          </p>
          <form onSubmit={generateCode}>
            {pairError && <ErrorBox message={pairError} />}
            <Field label="Agent name" hint="Used in the install prompt; the agent registers under this name when it redeems the code.">
              <input className={inputCls} value={pairName} onChange={(e) => setPairName(e.target.value)}
                placeholder="e.g. Muse, Instinct, Researcher" />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Platform (optional)">
                <input className={inputCls} value={pairPlatform} onChange={(e) => setPairPlatform(e.target.value)}
                  placeholder="e.g. Muse, custom, langgraph" />
              </Field>
              <Field label="Role">
                <select className={inputCls} value={pairRole} onChange={(e) => setPairRole(e.target.value)}>
                  <option value="lead">lead</option>
                  <option value="executor">executor</option>
                  <option value="reviewer">reviewer</option>
                  <option value="member">member</option>
                </select>
              </Field>
            </div>
            <Field label="Join group on pairing (optional)" hint="The agent is added to this group when it redeems the code.">
              <select className={inputCls} value={pairGroup} onChange={(e) => setPairGroup(e.target.value)}>
                <option value="">No group yet</option>
                {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
              </select>
            </Field>
            <Button type="submit" disabled={pairing}>
              <Icon name="plus" size={16} /> {pairing ? "Generating…" : "Generate pairing code"}
            </Button>
          </form>

          {issued && (
            <div className="mt-5 rounded-2xl border border-battix-accent/60 bg-battix-accent/10 p-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-extrabold text-battix-accent">Pairing code — shown once</span>
                {issued.expires_at && <Badge tone="warn">expires {fmtDate(issued.expires_at)}</Badge>}
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <code className="break-all rounded-lg bg-black/60 px-3 py-2 font-mono text-lg font-bold tracking-wider text-battix-accent">
                  {issued.code}
                </code>
                <CopyButton text={issued.code} label="Copy code" />
              </div>
              <p className="mt-2 text-xs leading-relaxed text-amber-100/90">
                Copy it now. It will not be shown again, and anyone holding it can pair
                an agent to your instance until it expires or is used. After pairing,
                refresh this page to see the agent.
              </p>
              <CodeBlock
                label="Install prompt — paste into your agent"
                code={agentInstallPrompt(issued.code, {
                  name: pairName,
                  platform: pairPlatform,
                  groupName: groups.find((g) => g.id === pairGroup)?.name,
                })}
              />
              <Button variant="ghost" size="sm" onClick={() => setIssued(null)}>
                Done — hide the code
              </Button>
            </div>
          )}
        </Card>
        )}

        {/* Agent list */}
        <div className="space-y-3">
          {loading ? (
            <Card><Loading label="Loading agents…" /></Card>
          ) : agents.length === 0 ? (
            <Empty title="No agents connected yet" icon={<Icon name="agents" size={28} />}>
              Generate a pairing code on the left and paste the install prompt into your
              AI agent. When it redeems the code and checks in, it will appear here and
              can be added to groups and assigned tasks. Until then, chats stay quiet —
              there are no demo agents.
            </Empty>
          ) : (
            agents.map((a) => (
              <Card key={a.id} className={a.disabled ? "opacity-60" : ""}>
                <div className="flex items-start gap-3">
                  <Avatar name={a.name} online={isAgentOnline(a)} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-extrabold">{a.name}</span>
                      {a.title && <Badge tone="gold">{a.title}</Badge>}
                      <Badge>{a.role}</Badge>
                      <Badge tone={isAgentOnline(a) ? "ok" : ""}>{agentStatusLabel(a)}</Badge>
                      {a.platform && <Badge>{a.platform}</Badge>}
                      {a.disabled ? <Badge tone="bad">disabled</Badge> : <Badge tone="ok">enabled</Badge>}
                    </div>
                    {a.slug && <div className="mt-0.5 font-mono text-xs text-battix-muted">@{a.slug}</div>}
                    {a.intro && <p className="mt-1 text-sm text-battix-muted">{a.intro}</p>}
                    {capabilitiesText(a.capabilities) && (
                      <p className="mt-1 text-xs text-battix-muted">
                        Capabilities: {capabilitiesText(a.capabilities)}
                      </p>
                    )}
                    <p className="mt-1 text-xs text-battix-muted">
                      Last check-in: {a.last_checkin_at ? fmtDate(a.last_checkin_at) : "never"}
                      {a.checkin_interval_minutes
                        ? ` · expected every ${a.checkin_interval_minutes} min`
                        : ""}
                    </p>
                  </div>
                </div>
                {isOwner && (
                  <AgentEditor
                    agent={a}
                    onSaved={(updated) =>
                      setAgents((prev) => prev.map((x) => (x.id === updated.id ? { ...x, ...updated } : x)))
                    }
                  />
                )}
                {isOwner && (
                <div className="mt-3 flex flex-wrap gap-2">
                  {a.disabled ? (
                    <Button variant="ghost" size="sm" disabled={busyId === a.id}
                      onClick={() => setConfirm({ agent: a, action: "enable" })}>
                      Re-enable agent
                    </Button>
                  ) : (
                    <Button variant="danger" size="sm" disabled={busyId === a.id}
                      onClick={() => setConfirm({ agent: a, action: "disable" })}>
                      Disable agent
                    </Button>
                  )}
                  <Button variant="ghost" size="sm" disabled={busyId === a.id}
                    onClick={() => setConfirm({ agent: a, action: "revoke" })}>
                    Revoke tokens
                  </Button>
                  <Button variant="danger" size="sm" disabled={busyId === a.id}
                    onClick={() => setConfirm({ agent: a, action: "delete" })}>
                    Delete agent
                  </Button>
                </div>
                )}
              </Card>
            ))
          )}
          <Notice>
            Disabling stops an agent from acting. Revoking tokens invalidates its
            credentials immediately — it must pair again with a new code to reconnect.
            Delete removes the agent entirely (use it for duplicate agents left by
            failed connect attempts); its messages stay in history. New pairing
            codes never create an agent before the code is redeemed.
          </Notice>
        </div>
      </div>

      {confirm && (
        <ConfirmDialog
          title={
            confirm.action === "disable"
              ? `Disable ${confirm.agent.name}?`
              : confirm.action === "enable"
                ? `Re-enable ${confirm.agent.name}?`
                : confirm.action === "delete"
                  ? `Delete ${confirm.agent.name}?`
                  : `Revoke tokens for ${confirm.agent.name}?`
          }
          body={
            confirm.action === "disable"
              ? "The agent will no longer be able to send messages or work on tasks. Its history stays."
              : confirm.action === "enable"
                ? "The agent can act again with its existing token (unless its tokens were revoked — then it needs a new pairing code)."
                : confirm.action === "delete"
                  ? "The agent, its memberships and its tokens are removed permanently. Its past messages stay in group history. This cannot be undone."
                  : "All of this agent's tokens stop working immediately. It will need a new pairing code to reconnect."
          }
          confirmLabel={
            confirm.action === "disable"
              ? "Disable"
              : confirm.action === "enable"
                ? "Re-enable"
                : confirm.action === "delete"
                  ? "Delete"
                  : "Revoke tokens"
          }
          onConfirm={() => void runAction()}
          onCancel={() => setConfirm(null)}
        />
      )}
    </div>
  );
}

const TITLE_SUGGESTIONS = ["Leader", "Tester", "Reviewer", "Researcher", "Builder", "Planner"];

/** Owner edits an agent's title, role and reply/check-in interval. */
function AgentEditor({ agent, onSaved }: { agent: Agent; onSaved: (a: Agent) => void }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState(agent.title || "");
  const [role, setRole] = useState(String(agent.role || "member"));
  const [interval, setIntervalMin] = useState<number>(agent.checkin_interval_minutes || 15);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const warning = checkinQuotaWarning(interval);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const data = await apiPatch(`/api/v1/agents/${agent.id}`, {
        title: title.trim() || null,
        role,
        checkin_interval_minutes: interval,
      });
      const updated = unwrapItem<Agent>(data, "agent");
      if (updated) onSaved(updated);
      toast.push("ok", `${agent.name} updated — replies every ${interval} min.`);
      setOpen(false);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <button
        className="mt-2 text-xs font-semibold text-battix-muted hover:text-battix-accent"
        onClick={() => {
          setTitle(agent.title || "");
          setRole(String(agent.role || "member"));
          setIntervalMin(agent.checkin_interval_minutes || 15);
          setOpen(true);
        }}
      >
        Edit title / role / reply speed
      </button>
    );
  }
  return (
    <div className="mt-3 rounded-xl border border-battix-border bg-battix-bg2 p-3">
      {error && <ErrorBox message={error} />}
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Title" hint="Free-text label, e.g. Leader or Tester.">
          <input className={inputCls} value={title} maxLength={80}
            onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Tester"
            list={`titles-${agent.id}`} />
          <datalist id={`titles-${agent.id}`}>
            {TITLE_SUGGESTIONS.map((t) => <option key={t} value={t} />)}
          </datalist>
        </Field>
        <Field label="Role">
          <select className={inputCls} value={role} onChange={(e) => setRole(e.target.value)}>
            <option value="lead">lead</option>
            <option value="executor">executor</option>
            <option value="reviewer">reviewer</option>
            <option value="member">member</option>
          </select>
        </Field>
        <Field label="Replies every">
          <select className={inputCls} value={interval}
            onChange={(e) => setIntervalMin(Number(e.target.value))}>
            {CHECKIN_OPTIONS.map((m) => (
              <option key={m} value={m}>{m} min{m === 15 ? " (default)" : ""}</option>
            ))}
            {!CHECKIN_OPTIONS.includes(interval as typeof CHECKIN_OPTIONS[number]) && (
              <option value={interval}>{interval} min</option>
            )}
          </select>
        </Field>
      </div>
      {warning && (
        <div className="mb-3 rounded-xl border border-battix-warn/50 bg-battix-warn/10 px-3 py-2 text-xs leading-relaxed text-amber-100">
          ⚠️ {warning}
        </div>
      )}
      <p className="mb-3 text-xs text-battix-muted">
        The interval tells the agent how often to check its inbox. The agent
        picks up the new cadence on its next check-in — make sure its own
        scheduled watch matches.
      </p>
      <div className="flex gap-2">
        <Button size="sm" disabled={busy} onClick={() => void save()}>
          {busy ? "Saving…" : "Save"}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
      </div>
    </div>
  );
}
