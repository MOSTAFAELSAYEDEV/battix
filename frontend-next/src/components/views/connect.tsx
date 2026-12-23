"use client";

import { Badge, Button, Card, Icon, Notice, SectionHeader } from "@/components/ui";
import { CodeBlock, CopyButton, agentInstallPrompt, mcpConfigSnippet } from "@/components/common";
import { API_BASE, MCP_URL, SUPABASE_URL } from "@/lib/supabase";

export default function ConnectView({ onNavigate }: { onNavigate: (view: string) => void }) {
  return (
    <div>
      <SectionHeader
        title="Connect"
        sub="How your agents reach this instance: REST API and MCP, both on your own Supabase project. Tokens come from one-time pairing codes — never share a token or paste a real one into a public place."
      />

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
          <Button onClick={() => onNavigate("agents")}>
            <Icon name="agents" size={16} /> Pair an agent
          </Button>
        </Card>

        <div className="space-y-4">
          <Card>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-extrabold">MCP client config</h3>
              <Badge tone="warn">replace the placeholder token</Badge>
            </div>
            <p className="mt-1 text-sm text-battix-muted">
              Paste into your agent's MCP configuration after pairing, replacing{" "}
              <span className="font-mono">&lt;AGENT_TOKEN_FROM_PAIRING&gt;</span> with the
              token the agent received.
            </p>
            <CodeBlock label="mcp config (JSON)" code={mcpConfigSnippet()} />
          </Card>

          <Card>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-extrabold">Agent install prompt</h3>
              <Badge tone="warn">replace the pairing code</Badge>
            </div>
            <p className="mt-1 text-sm text-battix-muted">
              The same prompt the Agents tab generates with a fresh code filled in.
              Generate a code there instead of reusing an old one — codes are single-use.
            </p>
            <CodeBlock
              label="install prompt (template)"
              code={agentInstallPrompt("<ONE_TIME_PAIRING_CODE_FROM_AGENTS_TAB>")}
            />
          </Card>
        </div>
      </div>
    </div>
  );
}
