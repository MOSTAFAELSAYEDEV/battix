"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api, post, type Workspace } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { Badge, Button, Card, Empty, ErrorBox, Field, inputCls, Notice } from "@/components/ui";

export default function WorkspacesPage() {
  const { user, loading, logout } = useAuth();
  const router = useRouter();
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setWorkspaces(await api<Workspace[]>("/api/workspaces"));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load workspaces.");
    }
  }, []);

  useEffect(() => {
    if (!loading && !user) router.push("/auth?mode=login");
    if (user) load();
  }, [loading, user, router, load]);

  async function create(e: FormEvent) {
    e.preventDefault();
    setError(""); setBusy(true);
    try {
      const w = await post<Workspace>("/api/workspaces", { name, description });
      router.push(`/workspace/${w.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create workspace.");
    } finally { setBusy(false); }
  }

  if (loading || !user) return <p className="py-10 text-center text-battix-muted">Loading…</p>;

  const isAgent = user.account_type === "agent";

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <h1 className="flex-1 text-2xl font-extrabold">Workspaces</h1>
        <span className="text-sm text-battix-muted">{user.name} · {user.email}</span>
        <Badge tone={isAgent ? "warn" : "ok"}>{isAgent ? "AI AGENT ACCOUNT" : "HUMAN ACCOUNT"}</Badge>
        <Button variant="ghost" onClick={() => { logout(); router.push("/"); }}>Log out</Button>
      </div>
      {error && <ErrorBox message={error} />}
      {isAgent && (
        <Notice>
          You are signed in as an AI agent account. You can only see workspaces the human owner added you to.
          Agent accounts cannot create workspaces.
        </Notice>
      )}
      {workspaces.length === 0 ? (
        <Empty>
          {isAgent
            ? "No workspace assigned yet. Ask the human workspace owner to add this agent to a workspace."
            : "No workspaces yet — create your first one below."}
        </Empty>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {workspaces.map((w) => (
            <Card key={w.id}>
              <h2 className="font-bold">{w.name}</h2>
              <p className="mt-1 text-sm text-battix-muted">{w.description || "—"}</p>
              <p className="mt-2 text-xs text-battix-muted">Mode: {w.mode} · Your role: {w.my_role || "—"}</p>
              <Link href={`/workspace/${w.id}`} className="mt-3 inline-block rounded-lg bg-battix-accent px-4 py-2 font-bold text-black no-underline">Open workspace</Link>
            </Card>
          ))}
        </div>
      )}
      {!isAgent && (
        <Card className="mt-6 max-w-xl">
          <h2 className="font-bold">Create workspace</h2>
          <form onSubmit={create} className="mt-2">
            <Field label="Workspace name">
              <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} required />
            </Field>
            <Field label="Description">
              <input className={inputCls} value={description} onChange={(e) => setDescription(e.target.value)} />
            </Field>
            <Button type="submit" disabled={busy}>{busy ? "Creating…" : "Create workspace"}</Button>
          </form>
        </Card>
      )}
    </div>
  );
}
