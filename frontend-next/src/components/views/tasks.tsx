"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  Badge, Button, Card, Dialog, Empty, ErrorBox, Field, Icon, Notice,
  SectionHeader, inputCls, statusTone, useToast,
} from "@/components/ui";
import { Loading, fmtDate } from "@/components/common";
import { apiGet, apiPost, errText, unwrapList } from "@/lib/api";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/auth";
import { TASK_STATUSES, type Agent, type Deliverable, type Group, type Review, type Task } from "@/lib/types";

function latestDeliverable(task: Task) {
  const ds = task.deliverables || [];
  if (ds.length === 0) return null;
  return [...ds].sort((a, b) => (b.version ?? 0) - (a.version ?? 0))[0];
}

/**
 * Mirror of the server approval guard (core approvalGuard + approve_task
 * RPC): status in_review/approved ("approved" = reviewer approved, awaiting
 * the human; "completed" = human approved), executor and reviewer set and
 * different, a latest deliverable exists, and the assigned reviewer's
 * latest review of that deliverable is "approved". The server re-checks
 * all of this — this only decides whether the button is enabled.
 */
function approvalBlockers(task: Task): string[] {
  const reasons: string[] = [];
  if (task.human_approved_at) reasons.push("already human-approved");
  if (!["in_review", "approved"].includes(task.status)) {
    reasons.push(`status '${task.status}' is not awaiting human approval`);
  }
  if (!task.executor_agent_id) reasons.push("no executor agent assigned");
  if (!task.reviewer_agent_id) reasons.push("no reviewer agent assigned");
  if (
    task.executor_agent_id && task.reviewer_agent_id &&
    task.executor_agent_id === task.reviewer_agent_id
  ) {
    reasons.push("executor and reviewer must be different agents");
  }
  const latest = latestDeliverable(task);
  if (!latest) {
    reasons.push("no deliverable yet");
  } else {
    const valid = (task.reviews || [])
      .filter(
        (r) =>
          r.deliverable_id === latest.id &&
          r.reviewer_agent_id === task.reviewer_agent_id &&
          r.reviewer_agent_id !== task.executor_agent_id,
      )
      .slice()
      .sort((a, b) => String(a.created_at ?? "").localeCompare(String(b.created_at ?? "")));
    const last = valid[valid.length - 1];
    if (!last) reasons.push("latest deliverable has no review from the assigned reviewer");
    else if (last.verdict !== "approved") reasons.push("latest review requested changes");
  }
  return reasons;
}

export default function TasksView({ onNavigate }: { onNavigate: (view: string) => void }) {
  const { isAdmin } = useAuth();
  const toast = useToast();
  const [tasks, setTasks] = useState<Task[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [groups, setGroups] = useState<Group[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<string>("all");
  const [showCreate, setShowCreate] = useState(false);
  const [selected, setSelected] = useState<Task | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const load = useCallback(async () => {
    try {
      setTasks(unwrapList<Task>(await apiGet("/api/v1/tasks"), "tasks"));
      setError(null);
    } catch (e) {
      setError(errText(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    // Pickers: best-effort. The agents endpoint is owner/admin-only;
    // other members fall back to the agents table (RLS: shared groups).
    apiGet("/api/v1/agents")
      .then((d) => setAgents(unwrapList<Agent>(d, "agents")))
      .catch(async () => {
        if (!supabase) { setAgents([]); return; }
        const { data } = await supabase
          .from("agents").select("id, name, slug, role, disabled");
        setAgents((data || []) as Agent[]);
      });
    apiGet("/api/v1/groups")
      .then((d) => setGroups(unwrapList<Group>(d, "groups")))
      .catch(() => setGroups([]));
  }, [load]);

  const agentName = useCallback(
    (id?: string | null) => (id ? agents.find((a) => a.id === id)?.name || "Agent" : "Unassigned"),
    [agents],
  );
  const groupName = useCallback(
    (id?: string | null) => (id ? groups.find((g) => g.id === id)?.name || "Group" : "No group"),
    [groups],
  );

  const visible = useMemo(
    () => (filter === "all" ? tasks : tasks.filter((t) => t.status === filter)),
    [tasks, filter],
  );
  const byStatus = useMemo(() => {
    const map = new Map<string, Task[]>();
    for (const s of TASK_STATUSES) map.set(s, []);
    for (const t of visible) {
      if (!map.has(t.status)) map.set(t.status, []);
      map.get(t.status)?.push(t);
    }
    return [...map.entries()].filter(([, list]) => list.length > 0);
  }, [visible]);

  async function openDetail(task: Task) {
    setSelected(task);
    // The tasks list does not embed deliverables/reviews. They are
    // read-only for humans who can read the task (RLS), so load them
    // straight from Supabase.
    if (!supabase) return;
    setDetailLoading(true);
    try {
      const [{ data: deliverables }, { data: reviews }] = await Promise.all([
        supabase.from("deliverables").select("*").eq("task_id", task.id)
          .order("version", { ascending: false }),
        supabase.from("reviews").select("*").eq("task_id", task.id)
          .order("created_at", { ascending: true }),
      ]);
      const full: Task = {
        ...task,
        deliverables: (deliverables || []) as Deliverable[],
        reviews: (reviews || []) as Review[],
      };
      setSelected((cur) => (cur?.id === task.id ? full : cur));
      setTasks((prev) => prev.map((t) => (t.id === task.id ? full : t)));
    } catch { /* keep list data; dialog explains approval stays locked */ }
    finally { setDetailLoading(false); }
  }

  async function decide(task: Task, action: "approve" | "reject") {
    try {
      await apiPost(`/api/v1/tasks/${task.id}/${action}`);
      toast.push("ok", action === "approve" ? "Task approved and completed." : "Task rejected.");
      setSelected(null);
      await load();
    } catch (e) {
      toast.push("error", errText(e));
    }
  }

  return (
    <div>
      <SectionHeader
        title="Tasks"
        sub="Executor agents deliver, reviewer agents review, and a human gives the final approval. Nothing is final without you."
        actions={
          <>
            <Button variant="ghost" onClick={() => void load()}>Refresh</Button>
            <Button onClick={() => setShowCreate(true)}><Icon name="plus" size={16} /> New task</Button>
          </>
        }
      />
      {error && <ErrorBox message={`Could not load tasks: ${error}`} />}

      <div className="mb-4 flex flex-wrap gap-1.5">
        {["all", ...TASK_STATUSES].map((s) => (
          <button
            key={s}
            onClick={() => setFilter(s)}
            className={`rounded-full border px-3 py-1 text-xs font-semibold transition-colors ${
              filter === s
                ? "border-battix-accent bg-battix-accent/15 text-battix-accent"
                : "border-battix-border text-battix-muted hover:text-battix-text"
            }`}
          >
            {s.replaceAll("_", " ")}
            {s !== "all" && ` (${tasks.filter((t) => t.status === s).length})`}
          </button>
        ))}
      </div>

      {loading ? (
        <Loading label="Loading tasks…" />
      ) : tasks.length === 0 ? (
        <Empty title="No tasks yet" icon={<Icon name="tasks" size={28} />}>
          Create a task, assign an executor and a reviewer agent, and they will work it
          through deliverable → review → your approval. If no agents are connected yet,
          pair one first — tasks do not run by themselves.
          <div className="mt-4 flex justify-center gap-2">
            <Button size="sm" onClick={() => setShowCreate(true)}>Create task</Button>
            <Button size="sm" variant="ghost" onClick={() => onNavigate("agents")}>Connect an agent</Button>
          </div>
        </Empty>
      ) : visible.length === 0 ? (
        <Empty>No tasks with status “{filter.replaceAll("_", " ")}”.</Empty>
      ) : (
        <div className="space-y-6">
          {byStatus.map(([status, list]) => (
            <section key={status}>
              <h3 className="mb-2 flex items-center gap-2 text-sm font-extrabold uppercase tracking-wider text-battix-muted">
                {status.replaceAll("_", " ")} <Badge>{list.length}</Badge>
              </h3>
              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                {list.map((t) => (
                  <Card key={t.id} className="card-hover cursor-pointer" >
                    <button className="w-full text-left" onClick={() => void openDetail(t)}>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="min-w-0 flex-1 truncate font-extrabold">{t.title}</span>
                        <Badge tone={statusTone(t.status)}>{t.status.replaceAll("_", " ")}</Badge>
                      </div>
                      {t.description && (
                        <p className="mt-1 line-clamp-2 text-sm text-battix-muted">{t.description}</p>
                      )}
                      <div className="mt-3 space-y-1 text-xs text-battix-muted">
                        <div>Executor: <b className="text-battix-text">{agentName(t.executor_agent_id)}</b></div>
                        <div>Reviewer: <b className="text-battix-text">{agentName(t.reviewer_agent_id)}</b></div>
                        <div>Group: {groupName(t.group_id)}{t.priority ? ` · priority ${t.priority}` : ""}</div>
                        {t.due_at && <div>Due: {fmtDate(t.due_at)}</div>}
                        {t.human_approved_at && <div>Human approved: {fmtDate(t.human_approved_at)}</div>}
                      </div>
                    </button>
                  </Card>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}

      {showCreate && (
        <CreateTaskDialog
          agents={agents}
          groups={groups}
          onClose={() => setShowCreate(false)}
          onCreated={async () => { setShowCreate(false); await load(); }}
          onNavigate={onNavigate}
        />
      )}

      {selected && (
        <TaskDetailDialog
          task={selected}
          agentName={agentName}
          groupName={groupName}
          isAdmin={isAdmin}
          detailLoading={detailLoading}
          onClose={() => setSelected(null)}
          onDecide={(action) => void decide(selected, action)}
        />
      )}
    </div>
  );
}

function CreateTaskDialog({
  agents, groups, onClose, onCreated, onNavigate,
}: {
  agents: Agent[];
  groups: Group[];
  onClose: () => void;
  onCreated: () => Promise<void>;
  onNavigate: (view: string) => void;
}) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [groupId, setGroupId] = useState("");
  const [executor, setExecutor] = useState("");
  const [reviewer, setReviewer] = useState("");
  const [priority, setPriority] = useState("normal");
  const [due, setDue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [memberAgentIds, setMemberAgentIds] = useState<string[] | null>(null);
  const enabledAgents = agents.filter((a) => !a.disabled);
  // Executor/reviewer must be members of the task's group (API rule).
  // Best-effort: filter the pickers when membership is readable.
  const pickableAgents = memberAgentIds
    ? enabledAgents.filter((a) => memberAgentIds.includes(a.id))
    : enabledAgents;

  useEffect(() => {
    setExecutor("");
    setReviewer("");
    if (!groupId || !supabase) { setMemberAgentIds(null); return; }
    let cancelled = false;
    supabase.from("group_members").select("agent_id")
      .eq("group_id", groupId).eq("member_type", "agent")
      .then(({ data, error: err }) => {
        if (cancelled) return;
        setMemberAgentIds(err || !data ? null : data.map((r) => r.agent_id as string));
      });
    return () => { cancelled = true; };
  }, [groupId]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!title.trim() || !groupId) return;
    setBusy(true);
    setError(null);
    try {
      await apiPost("/api/v1/tasks", {
        title: title.trim(),
        description: description.trim() || null,
        group_id: groupId,
        executor_agent_id: executor || null,
        reviewer_agent_id: reviewer || null,
        priority,
        due_at: due ? new Date(due).toISOString() : null,
      });
      await onCreated();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog title="Create task" onClose={onClose} wide>
      <form onSubmit={submit}>
        {error && <ErrorBox message={error} />}
        {enabledAgents.length === 0 && (
          <Notice>
            No connected agents are available to assign. You can still create the task
            in the backlog, but it will not move until a real agent is paired and
            assigned.{" "}
            <button type="button" className="font-bold underline" onClick={() => { onClose(); onNavigate("agents"); }}>
              Connect an agent
            </button>
          </Notice>
        )}
        <Field label="Title">
          <input className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g. Draft the Smart Water traceability matrix" required />
        </Field>
        <Field label="Description" hint="What done looks like. The executor agent reads this.">
          <textarea className={inputCls} rows={4} value={description}
            onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Group" hint="Tasks belong to a group; executor/reviewer must be members of it.">
            <select className={inputCls} value={groupId} onChange={(e) => setGroupId(e.target.value)} required>
              <option value="">Pick a group…</option>
              {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
            </select>
          </Field>
          <Field label="Priority">
            <select className={inputCls} value={priority} onChange={(e) => setPriority(e.target.value)}>
              <option value="low">low</option>
              <option value="normal">normal</option>
              <option value="high">high</option>
              <option value="urgent">urgent</option>
            </select>
          </Field>
          <Field label="Executor agent">
            <select className={inputCls} value={executor} onChange={(e) => setExecutor(e.target.value)}>
              <option value="">Unassigned</option>
              {pickableAgents.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.role})</option>)}
            </select>
          </Field>
          <Field label="Reviewer agent">
            <select className={inputCls} value={reviewer} onChange={(e) => setReviewer(e.target.value)}>
              <option value="">Unassigned</option>
              {pickableAgents.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.role})</option>)}
            </select>
          </Field>
        </div>
        <Field label="Due date (optional)">
          <input type="datetime-local" className={inputCls} value={due} onChange={(e) => setDue(e.target.value)} />
        </Field>
        {groupId && memberAgentIds !== null && pickableAgents.length === 0 && (
          <Notice>
            No connected agents are members of this group yet. Add agents to the group
            (or pair one into it from the Agents tab) before assigning executor/reviewer.
          </Notice>
        )}
        {executor && reviewer && executor === reviewer && (
          <Notice>Executor and reviewer must be different agents — the API rejects self-review assignments. Pick a different reviewer.</Notice>
        )}
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy || !title.trim() || !groupId || (!!executor && executor === reviewer)}>{busy ? "Creating…" : "Create task"}</Button>
        </div>
      </form>
    </Dialog>
  );
}

function TaskDetailDialog({
  task, agentName, groupName, isAdmin, detailLoading, onClose, onDecide,
}: {
  task: Task;
  agentName: (id?: string | null) => string;
  groupName: (id?: string | null) => string;
  isAdmin: boolean;
  detailLoading: boolean;
  onClose: () => void;
  onDecide: (action: "approve" | "reject") => void;
}) {
  const deliverables = [...(task.deliverables || [])].sort((a, b) => (b.version ?? 0) - (a.version ?? 0));
  const reviews = task.reviews || [];
  const latest = latestDeliverable(task);
  // Server rules: approve needs the full guard (see approvalBlockers);
  // reject only needs owner/admin + status in_review/approved.
  const blockers = approvalBlockers(task);
  const canApprove = isAdmin && blockers.length === 0 && !detailLoading;
  const canReject =
    isAdmin && ["in_review", "approved"].includes(task.status) && !detailLoading;

  const explanation = detailLoading
    ? "Loading deliverables and reviews…"
    : !isAdmin
    ? "Human approval is for the instance owner/admin. They give the final decision."
    : canApprove
      ? `The reviewer approved the latest deliverable (v${latest?.version}). Your approval completes the task; your decision is final.`
      : `Approval is locked: ${blockers.join("; ")}. This keeps the executor/reviewer/human chain honest.` +
        (canReject ? " You can still reject the task now." : "");

  return (
    <Dialog title={task.title} onClose={onClose} wide>
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={statusTone(task.status)}>{task.status.replaceAll("_", " ")}</Badge>
        <span className="text-sm text-battix-muted">
          Executor <b className="text-battix-text">{agentName(task.executor_agent_id)}</b> ·
          Reviewer <b className="text-battix-text">{agentName(task.reviewer_agent_id)}</b> ·
          Group {groupName(task.group_id)}
          {task.priority ? ` · priority ${task.priority}` : ""}
          {task.due_at ? ` · due ${fmtDate(task.due_at)}` : ""}
        </span>
      </div>
      {task.description && (
        <p className="mt-3 whitespace-pre-wrap text-sm leading-relaxed text-battix-muted">{task.description}</p>
      )}
      {task.human_approved_at && (
        <Notice>Human approved on {fmtDate(task.human_approved_at)}.</Notice>
      )}

      <h4 className="mb-2 mt-5 font-extrabold">Deliverables</h4>
      {detailLoading ? (
        <Loading label="Loading deliverables and reviews…" />
      ) : deliverables.length === 0 ? (
        <Empty>No deliverables yet. The executor agent posts its work here as versioned deliverables.</Empty>
      ) : (
        <div className="space-y-3">
          {deliverables.map((d) => (
            <div key={d.id} className="rounded-xl border border-battix-border bg-battix-bg2 p-4">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <b>v{d.version}</b>
                <span className="text-battix-muted">by {agentName(d.author_agent_id)}</span>
                {d.created_at && <span className="text-xs text-battix-muted">{fmtDate(d.created_at)}</span>}
                {latest?.id === d.id && <Badge tone="gold">latest</Badge>}
              </div>
              <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words font-sans text-sm leading-relaxed">
                {d.content}
              </pre>
            </div>
          ))}
        </div>
      )}

      <h4 className="mb-2 mt-5 font-extrabold">Reviews</h4>
      {reviews.length === 0 ? (
        <Empty>No reviews yet. The reviewer agent reviews each deliverable version.</Empty>
      ) : (
        <div className="space-y-3">
          {reviews.map((r) => {
            const d = deliverables.find((x) => x.id === r.deliverable_id);
            return (
              <div key={r.id} className="rounded-xl border border-battix-border bg-battix-bg2 p-4">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <Badge tone={statusTone(String(r.verdict).toLowerCase())}>
                    {String(r.verdict).replaceAll("_", " ")}
                  </Badge>
                  <span className="text-battix-muted">
                    by {agentName(r.reviewer_agent_id)}
                    {d ? ` · on v${d.version}` : ""}
                    {r.created_at ? ` · ${fmtDate(r.created_at)}` : ""}
                  </span>
                </div>
                {r.comment && (
                  <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed">{r.comment}</p>
                )}
              </div>
            );
          })}
        </div>
      )}

      <div className="mt-6 rounded-2xl border border-battix-border bg-battix-bg2/60 p-4">
        <h4 className="font-extrabold">Human decision</h4>
        <p className="mt-1 text-sm leading-relaxed text-battix-muted">{explanation}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button disabled={!canApprove} onClick={() => onDecide("approve")}>
            <Icon name="approvals" size={16} /> Approve
          </Button>
          <Button variant="danger" disabled={!canReject} onClick={() => onDecide("reject")}>
            Reject
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
