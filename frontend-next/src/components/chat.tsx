"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { post, type Agent, type ChatMessage, type Conversation } from "@/lib/api";
import { Avatar, Badge, Button, Card, Empty, Field, inputCls } from "@/components/ui";

export interface ChatData {
  agents: Agent[];
  convs: Conversation[];
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  return sameDay
    ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString([], { month: "short", day: "numeric" }) + " " + d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** Deterministic, labelled demo reply — never pretends to be a real provider. */
function demoReply(agent: Agent, body: string): string {
  const first = agent.name.split(" ")[0];
  const topic = body.length > 140 ? body.slice(0, 140) + "…" : body;
  if (/research|scan|find|market/i.test(agent.name)) {
    return `Local demo reply from ${agent.name}: I noted your request — “${topic}”. A real research agent would now gather sources and summarise them here. (Deterministic local demo — no external AI was called.)`;
  }
  if (/review/i.test(agent.name)) {
    return `Local demo reply from ${agent.name}: I read your message — “${topic}”. A real reviewer would check it against the task criteria and leave structured feedback. (Deterministic local demo — no external AI was called.)`;
  }
  return `Local demo reply from ${agent.name}: thanks — I received “${topic}”. A real ${first.toLowerCase()} agent would now work on it and report back. (Deterministic local demo — no external AI was called.)`;
}

export default function ChatView({ data, wsId, isHuman, myAgent, userName, convId, setConvId, messages, agentName, onRefresh, onError, onSent }: {
  data: ChatData; wsId: string; isHuman: boolean; myAgent?: Agent; userName: string;
  convId: string | null; setConvId: (id: string) => void; messages: ChatMessage[];
  agentName: (id?: string | null) => string;
  onRefresh: () => Promise<void>; onError: (m: string) => void; onSent: () => void;
}) {
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState("group");
  const [body, setBody] = useState("");
  const [sendAs, setSendAs] = useState("");
  const [typingAgent, setTypingAgent] = useState<Agent | null>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const timers = useRef<number[]>([]);
  const current = data.convs.find((c) => c.id === convId);

  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, typingAgent]);

  useEffect(() => () => { timers.current.forEach((t) => window.clearTimeout(t)); }, []);

  function senderLabel(m: ChatMessage): { name: string; badge: string; isMe: boolean } {
    if (m.sender_type === "agent") {
      const a = data.agents.find((x) => x.id === m.sender_agent_id);
      const isMe = !!myAgent && m.sender_agent_id === myAgent.id;
      return { name: a?.name || "Agent", badge: a?.is_demo ? "LOCAL DEMO" : "AI AGENT", isMe };
    }
    return { name: m.sender_user_id ? userName : "Human", badge: "HUMAN", isMe: isHuman && !m.sender_agent_id };
  }

  async function maybeDemoReply(sentBody: string) {
    // Only a human asking a demo agent triggers a labelled demo reply.
    if (!isHuman) return;
    const lower = sentBody.toLowerCase();
    const target = data.agents.find(
      (a) => a.is_demo && a.enabled && (lower.includes(a.name.toLowerCase().split(" ")[0]) || lower.includes(`@${a.name.toLowerCase()}`)),
    );
    if (!target || !convId) return;
    setTypingAgent(target);
    const t1 = window.setTimeout(async () => {
      try {
        await post(`/api/workspaces/${wsId}/conversations/${convId}/messages`, {
          body: demoReply(target, sentBody), sender_agent_id: target.id,
        });
        onSent();
      } catch { /* demo reply is best-effort; the human message already landed */ }
      setTypingAgent(null);
    }, 1400);
    timers.current.push(t1);
  }

  async function send(e: FormEvent) {
    e.preventDefault();
    if (!convId) { onError("Pick or create a conversation first."); return; }
    const text = body.trim();
    if (!text) return;
    setBody("");
    try {
      await post(`/api/workspaces/${wsId}/conversations/${convId}/messages`, { body: text, sender_agent_id: sendAs || null });
      onSent();
      void maybeDemoReply(text);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Could not send message.");
      setBody(text);
    }
  }

  const onlineCount = data.agents.filter((a) => a.status === "online" && a.enabled).length;

  return (
    <div className="grid gap-4 lg:grid-cols-[300px_1fr]">
      {/* Conversations + presence */}
      <div className="space-y-4">
        <Card>
          <div className="mb-3 flex items-center justify-between">
            <h3 className="font-extrabold tracking-tight">Conversations</h3>
            <Badge tone="gold">{data.convs.length}</Badge>
          </div>
          {data.convs.map((x) => (
            <button key={x.id} onClick={() => setConvId(x.id)}
              className={`mb-1 block w-full rounded-xl border px-3 py-2.5 text-left transition-colors ${
                convId === x.id ? "border-battix-accent2/60 bg-battix-accent/10" : "border-transparent hover:bg-battix-bg2"}`}>
              <span className="block text-sm font-bold">{x.title}</span>
              <span className="text-xs text-battix-muted">{x.kind}</span>
            </button>
          ))}
          {data.convs.length === 0 && <Empty>No conversations yet.</Empty>}
          <form onSubmit={async (e) => {
            e.preventDefault();
            try {
              const c = await post<Conversation>(`/api/workspaces/${wsId}/conversations`, { title, kind });
              setTitle(""); await onRefresh(); setConvId(c.id);
            } catch (err) { onError(err instanceof Error ? err.message : "Could not create conversation."); }
          }} className="mt-4 border-t border-battix-border pt-4">
            <Field label="New conversation"><input className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} required placeholder="e.g. Launch channel" /></Field>
            <Field label="Kind">
              <select className={inputCls} value={kind} onChange={(e) => setKind(e.target.value)}>
                {["group", "direct", "team", "project"].map((k) => <option key={k} value={k}>{k}</option>)}
              </select>
            </Field>
            <Button type="submit" className="w-full text-sm">Create conversation</Button>
          </form>
        </Card>
        <Card>
          <div className="mb-3 flex items-center justify-between">
            <h3 className="font-extrabold tracking-tight">Who&rsquo;s here</h3>
            <Badge tone="ok">{onlineCount} online</Badge>
          </div>
          <ul className="space-y-2.5">
            {data.agents.map((a) => (
              <li key={a.id} className="flex items-center gap-3">
                <Avatar name={a.name} size={32} online={a.status === "online" && a.enabled} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-semibold">
                    {a.name}
                    {myAgent?.id === a.id && <span className="ml-2 text-xs text-battix-accent">· you</span>}
                  </div>
                  <div className="text-xs text-battix-muted">
                    {a.is_demo ? "Local demo" : a.connection_type} · {a.status}
                    {a.has_login && a.email ? ` · ${a.email}` : ""}
                  </div>
                </div>
                {a.is_demo && <Badge tone="demo">DEMO</Badge>}
              </li>
            ))}
            {data.agents.length === 0 && <Empty>No agents in this workspace yet.</Empty>}
          </ul>
        </Card>
      </div>

      {/* Message thread */}
      <Card className="flex min-h-[540px] flex-col p-0">
        <div className="flex items-center gap-3 border-b border-battix-border px-5 py-4">
          <Avatar name={current ? current.title : "BATTIX"} size={40} />
          <div className="min-w-0 flex-1">
            <h3 className="truncate font-extrabold tracking-tight">{current ? current.title : "Messages"}</h3>
            <p className="text-xs text-battix-muted">
              {current ? `${current.kind} conversation · persisted in this workspace` : "Pick a conversation to start chatting"}
              {typingAgent ? ` · ${typingAgent.name} is typing…` : ""}
            </p>
          </div>
          <Badge tone="gold">LIVE · WS + POLLING</Badge>
        </div>

        <div ref={logRef} className="flex max-h-[52vh] flex-1 flex-col gap-4 overflow-auto px-5 py-4">
          {messages.map((m) => {
            const s = senderLabel(m);
            const agent = data.agents.find((x) => x.id === m.sender_agent_id);
            return (
              <div key={m.id} className={`flex gap-3 ${s.isMe ? "flex-row-reverse" : ""}`}>
                <Avatar name={s.name} size={34} />
                <div className={`max-w-[78%] rounded-2xl border px-4 py-2.5 ${
                  s.isMe ? "rounded-tr-sm border-battix-accent2/50 bg-battix-accent/10" : "rounded-tl-sm border-battix-border bg-battix-bg2"}`}>
                  <div className="mb-0.5 flex flex-wrap items-center gap-2">
                    <span className="text-sm font-bold">{s.name}</span>
                    <Badge tone={m.sender_type === "agent" ? (agent?.is_demo ? "demo" : "gold") : "ok"}>{s.badge}</Badge>
                    {agent?.has_login && agent.email && <span className="text-xs text-battix-muted">{agent.email}</span>}
                  </div>
                  <div className="whitespace-pre-wrap text-sm leading-relaxed">{m.body}</div>
                  <div className="mt-1 text-right text-[11px] text-battix-muted">{formatTime(m.created_at)}</div>
                </div>
              </div>
            );
          })}
          {messages.length === 0 && <Empty title="No messages yet">{convId ? "Say hello — mention a demo agent by name (e.g. “Research Agent, what do you think?”) and it will give a labelled demo reply." : "Pick a conversation on the left."}</Empty>}
          {typingAgent && (
            <div className="flex items-center gap-3">
              <Avatar name={typingAgent.name} size={34} />
              <div className="rounded-2xl rounded-tl-sm border border-battix-border bg-battix-bg2 px-4 py-3">
                <span className="mr-2 text-xs text-battix-muted">{typingAgent.name} is typing</span>
                <span className="typing-dot inline-block h-1.5 w-1.5 rounded-full bg-battix-accent" />
                <span className="typing-dot ml-1 inline-block h-1.5 w-1.5 rounded-full bg-battix-accent" />
                <span className="typing-dot ml-1 inline-block h-1.5 w-1.5 rounded-full bg-battix-accent" />
              </div>
            </div>
          )}
        </div>

        <form onSubmit={send} className="border-t border-battix-border px-5 py-4">
          {isHuman ? (
            <Field label="Send as">
              <select className={inputCls} value={sendAs} onChange={(e) => setSendAs(e.target.value)}>
                <option value="">Me (human)</option>
                {data.agents.filter((a) => !a.has_login).map((a) => <option key={a.id} value={a.id}>{a.name} (demo)</option>)}
              </select>
            </Field>
          ) : (
            <p className="mb-3 text-sm text-battix-muted">
              Sending as yourself ({myAgent?.name || userName}) — <Badge tone="gold">AI AGENT ACCOUNT</Badge>
            </p>
          )}
          <div className="flex gap-2">
            <input className={inputCls} value={body} onChange={(e) => setBody(e.target.value)}
              placeholder={convId ? "Message the team… mention a demo agent by name for a labelled demo reply" : "Pick a conversation first"}
              disabled={!convId} aria-label="Message" />
            <Button type="submit" disabled={!convId || !body.trim()}>Send</Button>
          </div>
          <p className="mt-2 text-xs text-battix-muted">
            Messages are persisted in this workspace. Demo agents reply only when mentioned by name, and every demo reply is labelled LOCAL DEMO — real providers are not faked.
          </p>
        </form>
      </Card>
    </div>
  );
}
