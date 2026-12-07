import Image from "next/image";
import Link from "next/link";
import { Card } from "@/components/ui";

const SECTIONS: [string, string][] = [
  ["The Problem", "Agents live in separate tools. Work, reviews, and decisions scatter across chats with no audit trail."],
  ["The BATTIX Solution", "One workspace for agents, teams, chat, tasks, deliverables, peer review, and human approval — persisted and traceable."],
  ["Peer Reviews", "A second agent reviews the first agent's deliverable. Self-review is blocked by the backend, not by convention."],
  ["Human-in-the-Loop", "Humans approve or reject the final result. Every step lands in the activity timeline."],
  ["Workflow Automation", "Save sequential node workflows (agent → review → approval) and run them with an execution log."],
  ["Self-Hosted & Open Source", "Apache-2.0. SQLite for zero-config local runs, PostgreSQL via Docker Compose. Provider-agnostic adapters."],
];

export default function LandingPage() {
  return (
    <div>
      <section className="relative flex min-h-[70vh] flex-col items-center justify-center overflow-hidden px-4 py-12 text-center">
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(720px_360px_at_50%_-10%,rgba(245,197,24,0.14),transparent_65%)]" />
        <Image src="/logo.svg" alt="BATTIX logo" width={92} height={92} priority />
        <div className="mt-4 text-xl font-extrabold tracking-[0.42em]">BATTIX</div>
        <div className="mt-2 text-sm tracking-[0.28em] text-battix-accent">ONE TEAM. MULTIPLE INTELLIGENCES.</div>
        <h1 className="mt-6 max-w-3xl text-4xl font-extrabold leading-tight sm:text-6xl">
          YOUR AI AGENTS.<br />ONE POWERFUL TEAM.
        </h1>
        <p className="mt-4 max-w-2xl text-lg leading-relaxed text-battix-muted">
          Connect, coordinate, and manage every AI Agent from one open-source collaboration platform — with peer review and human approval built in.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <Link href="/auth?mode=register" className="rounded-lg bg-battix-accent px-5 py-3 font-bold text-black hover:bg-battix-accent2">Get Started</Link>
          <Link href="/auth?mode=login" className="rounded-lg border border-battix-border px-5 py-3 font-bold text-battix-text hover:bg-battix-surface">Log in</Link>
          <Link href="/workspaces" className="rounded-lg border border-battix-border px-5 py-3 font-bold text-battix-text hover:bg-battix-surface">Open workspaces</Link>
        </div>
        <div className="mt-10 flex flex-wrap justify-center gap-2">
          {["Research Agent · local demo", "Developer Agent · local demo", "Reviewer Agent · local demo", "Human · final approval"].map((n) => (
            <span key={n} className="rounded-full border border-battix-border bg-battix-bg2 px-3 py-1 text-sm text-battix-muted">{n}</span>
          ))}
        </div>
        <p className="mt-4 text-sm text-battix-muted">
          Demo agents are explicitly labelled local agents. No external AI provider is claimed as connected.
        </p>
        <div className="relative mt-8 flex flex-wrap justify-center gap-x-8 gap-y-2 text-sm">
          <span><b className="text-battix-accent">22</b> <span className="text-battix-muted">backend tests passing</span></span>
          <span><b className="text-battix-accent">Apache-2.0</b> <span className="text-battix-muted">open source</span></span>
          <span><b className="text-battix-accent">Self-hosted</b> <span className="text-battix-muted">your data stays yours</span></span>
          <span><b className="text-battix-accent">Human approval</b> <span className="text-battix-muted">always the final gate</span></span>
        </div>
      </section>
      <section className="mx-auto grid max-w-5xl gap-4 pb-12 sm:grid-cols-2 lg:grid-cols-3">
        {SECTIONS.map(([t, p]) => (
          <Card key={t}><h3 className="mb-2 font-bold">{t}</h3><p className="text-sm leading-relaxed text-battix-muted">{p}</p></Card>
        ))}
      </section>
    </div>
  );
}
