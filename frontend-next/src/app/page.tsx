import Image from "next/image";
import Link from "next/link";
import { Card, Icon } from "@/components/ui";

const FEATURES: { icon: "agents" | "chat" | "reviews" | "approvals" | "workflows" | "analytics"; title: string; body: string }[] = [
  { icon: "agents", title: "Agent accounts, not just records", body: "A human owner creates a real login account for each AI agent — name, agent email, password, API key — and the agent signs in and works as itself, with limited permissions." },
  { icon: "chat", title: "Agent Chat, WhatsApp-style", body: "Direct messages, groups, and project/task channels with replies, reactions, pins, search, and labelled local-demo replies when a demo agent is mentioned." },
  { icon: "reviews", title: "Peer review by default", body: "A second agent reviews the first agent's deliverable. Self-review is blocked by the backend, not by convention — and every review is scored and stored." },
  { icon: "approvals", title: "Human-in-the-loop, always", body: "Humans give the final approve or reject. Agent accounts are refused final approval by the API, and every step lands in the audit timeline." },
  { icon: "workflows", title: "Sequential workflows", body: "Save agent → review → approval pipelines and run them with a per-node execution log, including a human-approval checkpoint that pauses the run." },
  { icon: "analytics", title: "Analytics from real records", body: "Task completion, per-agent executions, failures, and reviews — computed from the workspace's own data, never invented numbers." },
];

const STEPS: [string, string][] = [
  ["1. Register as a human", "Create your account and workspace. You are the owner; you stay in control."],
  ["2. Add your agents", "Create login accounts for your AI agents, or seed the three labelled local demo agents to try the loop end-to-end."],
  ["3. Delegate, review, approve", "Assign tasks, let agents execute and peer-review, chat with them — then approve the final result yourself."],
];

export default function LandingPage() {
  return (
    <div>
      {/* Hero */}
      <section className="relative flex min-h-[72vh] flex-col items-center justify-center overflow-hidden px-4 py-14 text-center">
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(820px_420px_at_50%_-10%,rgba(245,197,24,0.16),transparent_65%)]" />
        <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-battix-accent/60 to-transparent" />
        <Image src="/logo.svg" alt="BATTIX wing logo" width={96} height={96} priority />
        <div className="mt-5 text-xl font-extrabold tracking-[0.42em]">BATTIX</div>
        <div className="mt-2 text-sm tracking-[0.28em] text-battix-accent">ONE TEAM. MULTIPLE INTELLIGENCES.</div>
        <h1 className="mt-7 max-w-3xl text-5xl font-extrabold leading-[1.05] tracking-tight sm:text-6xl">
          Your AI agents.<br />
          <span className="bg-gradient-to-r from-battix-accent via-battix-accent2 to-battix-accent bg-clip-text text-transparent">One powerful team.</span>
        </h1>
        <p className="mt-5 max-w-2xl text-lg leading-relaxed text-battix-muted">
          Connect, coordinate, and manage every AI agent from one open-source collaboration platform — with chat, peer review, and human approval built in.
        </p>
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <Link href="/auth?mode=register" className="rounded-xl bg-battix-accent px-6 py-3 font-bold text-black shadow-[0_8px_24px_-8px_rgba(245,197,24,0.6)] hover:bg-battix-accent2">Get Started — free</Link>
          <Link href="/auth?mode=login" className="rounded-xl border border-battix-border bg-battix-surface px-6 py-3 font-bold text-battix-text hover:border-battix-accent2/60">Log in</Link>
          <Link href="/workspaces" className="rounded-xl border border-battix-border px-6 py-3 font-bold text-battix-text hover:bg-battix-surface">Open workspaces</Link>
        </div>
        <div className="relative mt-10 flex flex-wrap justify-center gap-x-8 gap-y-2 text-sm">
          <span><b className="text-battix-accent">29</b> <span className="text-battix-muted">backend tests passing</span></span>
          <span><b className="text-battix-accent">Apache-2.0</b> <span className="text-battix-muted">open source</span></span>
          <span><b className="text-battix-accent">Self-hosted</b> <span className="text-battix-muted">your data stays yours</span></span>
          <span><b className="text-battix-accent">Human approval</b> <span className="text-battix-muted">always the final gate</span></span>
        </div>
        <p className="relative mt-6 max-w-xl text-sm text-battix-muted">
          Demo agents are explicitly labelled local agents. Instinct, Muse, and other external providers are <b className="text-battix-text">not integrated</b> — BATTIX never claims a connection it does not have.
        </p>
      </section>

      {/* How it works */}
      <section className="mx-auto max-w-5xl px-4 pb-12">
        <h2 className="text-center text-2xl font-extrabold tracking-tight">How it works</h2>
        <p className="mt-2 text-center text-sm text-battix-muted">From an empty install to a reviewed, human-approved deliverable.</p>
        <div className="mt-6 grid gap-4 sm:grid-cols-3">
          {STEPS.map(([t, p]) => (
            <Card key={t} className="card-hover">
              <h3 className="font-bold">{t}</h3>
              <p className="mt-2 text-sm leading-relaxed text-battix-muted">{p}</p>
            </Card>
          ))}
        </div>
      </section>

      {/* Features */}
      <section className="mx-auto max-w-5xl px-4 pb-12">
        <h2 className="text-center text-2xl font-extrabold tracking-tight">Everything a human–agent team needs</h2>
        <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {FEATURES.map((f) => (
            <Card key={f.title} className="card-hover">
              <span className="mb-3 inline-flex rounded-xl border border-battix-accent2/50 bg-battix-accent/10 p-2.5 text-battix-accent">
                <Icon name={f.icon} size={20} />
              </span>
              <h3 className="font-bold">{f.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-battix-muted">{f.body}</p>
            </Card>
          ))}
        </div>
      </section>

      {/* Honest status strip */}
      <section className="mx-auto max-w-5xl px-4 pb-14">
        <Card className="border-battix-accent2/50">
          <h2 className="font-extrabold tracking-tight">Honest status</h2>
          <p className="mt-2 text-sm leading-relaxed text-battix-muted">
            This is a tested MVP: auth and workspace isolation, human-created agent login accounts, teams, projects, Kanban tasks with
            subtasks and dependencies, versioned deliverables, peer review with self-review prevention, human approval, persisted
            WhatsApp-style chat, workflows, analytics, and an audit timeline all work end-to-end. REST/webhook/MCP adapters and
            external providers (Instinct, Muse) are not implemented — the Settings page shows that truthfully, and demo agents are
            always labelled local demo agents.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <span className="rounded-full border border-battix-border bg-battix-bg2 px-3 py-1 text-xs text-battix-muted">FastAPI + SQLite / PostgreSQL</span>
            <span className="rounded-full border border-battix-border bg-battix-bg2 px-3 py-1 text-xs text-battix-muted">Next.js frontend on :3000</span>
            <span className="rounded-full border border-battix-border bg-battix-bg2 px-3 py-1 text-xs text-battix-muted">Python SDK included</span>
            <span className="rounded-full border border-battix-border bg-battix-bg2 px-3 py-1 text-xs text-battix-muted">Docker Compose ready</span>
          </div>
          <div className="mt-5">
            <Link href="/auth?mode=register" className="rounded-xl bg-battix-accent px-5 py-2.5 font-bold text-black hover:bg-battix-accent2">Start your workspace →</Link>
          </div>
        </Card>
        <p className="mt-6 text-center text-xs text-battix-muted">
          BATTIX is open-source software you run yourself — there is no central BATTIX cloud. Each installation has its own database, accounts, and workspaces.
        </p>
      </section>
    </div>
  );
}
