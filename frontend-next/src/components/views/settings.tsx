"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  Badge, Button, Card, ErrorBox, Field, Notice, SectionHeader, inputCls, useToast,
} from "@/components/ui";
import { Loading, OwnerOnly } from "@/components/common";
import { apiGet, apiPatch, errText, unwrapItem } from "@/lib/api";
import { prettifyDisplayName, useAuth } from "@/lib/auth";
import type { InstanceSettings } from "@/lib/types";

const LIMIT_FIELDS: {
  key: keyof Omit<InstanceSettings, "id" | "signup_mode">;
  label: string;
  hint: string;
}[] = [
  { key: "max_agents", label: "Max agents", hint: "Paired agents allowed on this instance." },
  { key: "max_groups", label: "Max groups", hint: "Groups (including DMs) allowed." },
  { key: "max_group_members", label: "Max members per group", hint: "Humans + agents in one group." },
  { key: "max_message_length", label: "Max message length (characters)", hint: "Longer messages are rejected by the API." },
  { key: "max_messages_per_day_per_agent", label: "Max messages / day / agent", hint: "Keeps a looping agent from burning your free-tier quota." },
  { key: "max_tasks_per_day_per_agent", label: "Max tasks / day / agent", hint: "Task creations per agent per day." },
  { key: "retention_days", label: "Message retention (days)", hint: "Recorded policy only for now — no automatic cleanup job runs yet, so nothing is auto-deleted." },
  { key: "pairing_ttl_minutes", label: "Pairing code lifetime (minutes)", hint: "How long a one-time pairing code stays valid." },
];

export default function SettingsView() {
  const { isOwner, profile, refreshProfile } = useAuth();
  const [displayName, setDisplayName] = useState("");
  const [savingName, setSavingName] = useState(false);
  const toast = useToast();
  const [settings, setSettings] = useState<InstanceSettings | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    if (!isOwner) { setLoading(false); return; }
    try {
      const data = await apiGet("/api/v1/settings");
      const s = unwrapItem<InstanceSettings>(data, "settings");
      if (!s) throw new Error("The API returned no settings.");
      setSettings(s);
      setDraft({
        signup_mode: String(s.signup_mode ?? "closed"),
        ...Object.fromEntries(LIMIT_FIELDS.map((f) => [f.key, String(s[f.key] ?? "")])),
      });
      setError(null);
    } catch (e) {
      setError(errText(e));
    } finally {
      setLoading(false);
    }
  }, [isOwner]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (profile) setDisplayName(prettifyDisplayName(profile.display_name));
  }, [profile]);

  async function saveDisplayName(e: FormEvent) {
    e.preventDefault();
    if (!displayName.trim()) return;
    setSavingName(true);
    try {
      await apiPatch("/api/v1/profile", { display_name: displayName.trim() });
      await refreshProfile();
      toast.push("ok", "Display name saved.");
    } catch (err) {
      toast.push("error", errText(err));
    } finally {
      setSavingName(false);
    }
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    const body: Record<string, unknown> = { signup_mode: draft.signup_mode };
    for (const f of LIMIT_FIELDS) {
      if (draft[f.key] === "" || draft[f.key] === undefined) continue;
      const n = Number(draft[f.key]);
      if (!Number.isFinite(n) || n < 1) {
        setError(`${f.label} must be a positive number.`);
        setSaving(false);
        return;
      }
      body[f.key] = Math.trunc(n);
    }
    try {
      await apiPatch("/api/v1/settings", body);
      toast.push("ok", "Instance settings saved.");
      await load();
    } catch (err) {
      setError(errText(err));
    } finally {
      setSaving(false);
    }
  }

  const profileCard = (
    <Card className="mb-4 max-w-2xl">
      <h3 className="mb-3 font-extrabold">Your profile</h3>
      <form onSubmit={saveDisplayName} className="flex flex-wrap items-end gap-3">
        <div className="min-w-[220px] flex-1">
          <Field label="Display name" hint="Shown in chat, members lists, and the sidebar.">
            <input
              className={inputCls} value={displayName} dir="auto" maxLength={100}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="e.g. Mustafa Elsayed"
            />
          </Field>
        </div>
        <Button type="submit" disabled={savingName || !displayName.trim()} className="mb-4">
          {savingName ? "Saving…" : "Save name"}
        </Button>
      </form>
    </Card>
  );

  if (!isOwner) {
    return (
      <div>
        <SectionHeader title="Settings" sub="Your profile and instance policy." />
        {profileCard}
        <OwnerOnly>
          Instance settings are owner-only.
          {profile ? ` You are signed in as ${prettifyDisplayName(profile.display_name)} (${profile.role}).` : ""}
        </OwnerOnly>
      </div>
    );
  }

  return (
    <div>
      {profileCard}
      <SectionHeader
        title="Settings"
        sub="Signup policy and usage limits for your instance. Limits are enforced by the API, so a misbehaving agent cannot burn through your Supabase free tier."
        actions={settings && <Badge tone={settings.signup_mode === "open" ? "warn" : "ok"}>
          signups: {settings.signup_mode}
        </Badge>}
      />
      {error && <ErrorBox message={error} />}
      {loading ? (
        <Loading label="Loading settings…" />
      ) : !settings ? (
        <Notice>
          Settings could not be loaded. Check that the BATTIX API is deployed and your
          account has the owner role, then refresh.
        </Notice>
      ) : (
        <Card className="max-w-2xl">
          <form onSubmit={save}>
            <Field
              label="Signup mode"
              hint="Advisory record of your policy — the real switch is in Supabase Auth (Authentication → Providers → Email → disable signups). Closed is the safe default for a personal instance."
            >
              <select
                className={inputCls}
                value={draft.signup_mode || "closed"}
                onChange={(e) => setDraft((d) => ({ ...d, signup_mode: e.target.value }))}
              >
                <option value="closed">closed — no new signups</option>
                <option value="invite">invite — invited users only</option>
                <option value="open">open — anyone can sign up</option>
                {draft.signup_mode &&
                  !["closed", "invite", "open"].includes(draft.signup_mode) && (
                    <option value={draft.signup_mode}>{draft.signup_mode} (current)</option>
                  )}
              </select>
            </Field>
            {draft.signup_mode === "open" && (
              <Notice>
                Open signups are risky on a self-hosted instance: strangers could consume
                your quota. Prefer closed/invite, and also disable signups in the Supabase
                dashboard (Authentication → Providers → Email) once your accounts exist.
              </Notice>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              {LIMIT_FIELDS.map((f) => (
                <Field key={f.key} label={f.label} hint={f.hint}>
                  <input
                    type="number"
                    min={1}
                    step={1}
                    className={inputCls}
                    value={draft[f.key] ?? ""}
                    onChange={(e) => setDraft((d) => ({ ...d, [f.key]: e.target.value }))}
                  />
                </Field>
              ))}
            </div>
            <p className="mb-4 text-xs leading-relaxed text-battix-muted">
              Attachments live in your Supabase storage bucket. Keep an eye on the
              free-tier storage quota in your Supabase dashboard as files accumulate.
            </p>
            <div className="flex gap-2">
              <Button type="submit" disabled={saving}>{saving ? "Saving…" : "Save settings"}</Button>
              <Button variant="ghost" onClick={() => void load()} disabled={saving}>Reload</Button>
            </div>
          </form>
        </Card>
      )}
    </div>
  );
}
