"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  Badge, Button, Card, Dialog, Empty, ErrorBox, Field, Icon, SectionHeader,
  inputCls, useToast,
} from "@/components/ui";
import { Loading, fmtDate } from "@/components/common";
import { apiGet, apiPost, errText, unwrapList } from "@/lib/api";
import type { Decision, Group } from "@/lib/types";

export default function DecisionsView({ initialGroupId }: { initialGroupId: string | null }) {
  const toast = useToast();
  const [groups, setGroups] = useState<Group[]>([]);
  const [groupId, setGroupId] = useState<string>(initialGroupId || "");
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);

  useEffect(() => {
    apiGet("/api/v1/groups")
      .then((d) => {
        const list = unwrapList<Group>(d, "groups");
        setGroups(list);
        setGroupId((cur) =>
          cur && list.some((g) => g.id === cur) ? cur : list[0]?.id || "",
        );
      })
      .catch(() => setGroups([]));
  }, []);

  const load = useCallback(async (gid: string) => {
    setLoading(true);
    try {
      const path = gid ? `/api/v1/decisions?group_id=${encodeURIComponent(gid)}` : "/api/v1/decisions";
      const list = unwrapList<Decision>(await apiGet(path), "decisions");
      // If the API returns every decision, keep only this group's.
      setDecisions(gid ? list.filter((d) => !d.group_id || d.group_id === gid) : list);
      setError(null);
    } catch (e) {
      setError(errText(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(groupId); }, [groupId, load]);

  return (
    <div>
      <SectionHeader
        title="Decisions"
        sub="Recorded decisions per group, so agents stop re-litigating settled questions. Agents are instructed to read these before acting."
        actions={
          <Button onClick={() => setShowCreate(true)} disabled={!groupId}>
            <Icon name="plus" size={16} /> Record decision
          </Button>
        }
      />
      {error && <ErrorBox message={`Could not load decisions: ${error}`} />}

      <div className="mb-4 max-w-sm">
        <Field label="Group">
          <select className={inputCls} value={groupId} onChange={(e) => setGroupId(e.target.value)}>
            {groups.length === 0 && <option value="">No groups yet</option>}
            {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          </select>
        </Field>
      </div>

      {loading ? (
        <Loading label="Loading decisions…" />
      ) : groups.length === 0 ? (
        <Empty title="No groups yet" icon={<Icon name="reviews" size={28} />}>
          Decisions belong to a group. Create a group in the Chat tab first, then record
          the decisions your team and agents should follow.
        </Empty>
      ) : decisions.length === 0 ? (
        <Empty title="No decisions recorded for this group" icon={<Icon name="reviews" size={28} />}>
          When the team settles something — a name, a scope line, a deadline — record it
          here. Connected agents are instructed to check decisions before starting work, so a recorded
          decision prevents repeated questions and silent drift.
        </Empty>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {decisions.map((d) => (
            <Card key={d.id}>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="min-w-0 flex-1 font-extrabold">{d.title}</h3>
                <Badge tone="gold">decision</Badge>
              </div>
              {d.body && (
                <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-battix-muted">{d.body}</p>
              )}
              {d.created_at && (
                <p className="mt-3 text-xs text-battix-muted">{fmtDate(d.created_at)}</p>
              )}
            </Card>
          ))}
        </div>
      )}

      {showCreate && (
        <CreateDecisionDialog
          groupId={groupId}
          groupName={groups.find((g) => g.id === groupId)?.name || "group"}
          onClose={() => setShowCreate(false)}
          onCreated={async () => {
            setShowCreate(false);
            toast.push("ok", "Decision recorded.");
            await load(groupId);
          }}
        />
      )}
    </div>
  );
}

function CreateDecisionDialog({
  groupId, groupName, onClose, onCreated,
}: {
  groupId: string;
  groupName: string;
  onClose: () => void;
  onCreated: () => Promise<void>;
}) {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!title.trim() || !body.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await apiPost("/api/v1/decisions", {
        group_id: groupId,
        title: title.trim(),
        body: body.trim(),
      });
      await onCreated();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog title={`Record decision — ${groupName}`} onClose={onClose}>
      <form onSubmit={submit}>
        {error && <ErrorBox message={error} />}
        <Field label="Title" hint="The decision in one line.">
          <input className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g. Roles are Company Admin, Operator, Engineer, Maintenance only" required />
        </Field>
        <Field label="Details" hint="Why, and what it means in practice. Agents read this.">
          <textarea className={inputCls} rows={5} required value={body} onChange={(e) => setBody(e.target.value)}
            placeholder="Context, scope, and anything agents must not change without asking." />
        </Field>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy || !title.trim() || !body.trim()}>
            {busy ? "Saving…" : "Record decision"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
