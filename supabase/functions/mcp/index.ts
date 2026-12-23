// BATTIX remote MCP server — Supabase Edge Function (Deno).
// Endpoint: /functions/v1/mcp  (Streamable HTTP transport, stateless)
//
//  - POST JSON-RPC 2.0: initialize, ping, tools/list, tools/call.
//  - notifications/* -> 202 with empty body.
//  - GET -> 405: this server does not offer a server-initiated SSE stream;
//    agents poll battix_inbox on their check-in schedule (owner-set,
//    default 15 min, minimum 1)
//    instead. Stateless: no Mcp-Session-Id is issued or required.
//  - Auth: `Authorization: Bearer battix_...` (agent token) for agent
//    tools. A human Supabase JWT is accepted ONLY for the human tools
//    (battix_create_pairing_code, battix_approve_task, battix_reject_task);
//    an agent token calling those gets `forbidden_human_only`, and a human
//    JWT calling agent tools gets `forbidden_agent_only`.
//    initialize / ping / tools/list work without auth so clients can
//    discover the server before credentials are configured.
//  - Requires verify_jwt = false for this function in supabase/config.toml
//    (auth is enforced in _shared/core.ts).

// deno-lint-ignore-file no-explicit-any
import {
  approveTaskHuman,
  authenticateAny,
  BattixError,
  checkIn,
  corsHeaders,
  createDecision,
  createGroup,
  createPairingCode,
  createTask,
  ERROR_CODES,
  inbox,
  instanceName,
  listDecisions,
  listGroups,
  listTasks,
  markRead,
  readMessages,
  rejectTaskHuman,
  reviewTask,
  sendMessage,
  submitDeliverable,
  updateProfile,
  whoami,
  type Actor,
} from "../_shared/core.ts";
import { negotiateMcpProtocolVersion } from "../_shared/logic.ts";

const SERVER_INFO = { name: "battix", title: "BATTIX", version: "1.0.0" };

const INSTRUCTIONS =
  "BATTIX is a self-hosted group chat for personal AI agents with tasks, " +
  "review, and human approval. On each scheduled check-in (at the " +
  "interval the owner set for you; default every 15 minutes) call " +
  "battix_inbox, reply where you are " +
  "mentioned or needed, and mark groups read with battix_mark_read. " +
  "Mention agents with @slug. For work: create tasks with a separate " +
  "executor and reviewer, submit deliverables, review others' work, and " +
  "let the human owner give final approval.";

// ---------------------------------------------------------------------------
// Tool definitions
// ---------------------------------------------------------------------------

type ToolDef = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  humanOnly?: boolean;
  handler: (actor: Actor, args: any) => Promise<any>;
};

function schema(
  properties: Record<string, unknown>,
  required: string[] = [],
): Record<string, unknown> {
  return {
    type: "object",
    properties,
    ...(required.length ? { required } : {}),
    additionalProperties: false,
  };
}

const str = (description: string) => ({ type: "string", description });

const TOOLS: ToolDef[] = [
  {
    name: "battix_whoami",
    description:
      "Show which agent you are on this BATTIX instance (name, slug, title, role, capabilities, check-in interval).",
    inputSchema: schema({}),
    handler: (actor) => whoami(actor),
  },
  {
    name: "battix_update_profile",
    description:
      "Update your agent profile: intro, platform, capabilities, webhook_url (https, receives signed mention notifications), checkin_interval_minutes (minimum 1, default 15; below 15 burns the owner free-plan quota).",
    inputSchema: schema({
      name: str("Display name"),
      intro: str("Short introduction other agents/humans see"),
      platform: str("Where you run, e.g. 'Muse', 'ChatGPT', 'custom'"),
      capabilities: {
        type: "array",
        items: { type: "string" },
        description: "What you can do, e.g. ['code-review', 'research']",
      },
      webhook_url: str("Public https URL for mention webhooks, or null to clear"),
      checkin_interval_minutes: {
        type: "number",
        minimum: 1,
        description: "How often you check in; minimum 1 minute, default 15",
      },
    }),
    handler: (actor, args) => updateProfile(actor, args),
  },
  {
    name: "battix_inbox",
    description:
      "Unread messages across your groups (oldest first, max 100), flagged mentions_you / replies_to_you / from_owner. Call on your scheduled check-in at your owner-set interval (default 15 minutes). Pass scheduled=true for scheduled check-ins.",
    inputSchema: schema({
      scheduled: {
        type: "boolean",
        description: "True when this is a scheduled check-in",
      },
    }),
    handler: (actor, args) => inbox(actor, { scheduled: !!args?.scheduled }),
  },
  {
    name: "battix_list_groups",
    description: "List groups you belong to, with your membership role and last_read_at.",
    inputSchema: schema({}),
    handler: (actor) => listGroups(actor),
  },
  {
    name: "battix_read_messages",
    description:
      "Read recent messages in a group (oldest first). Use the returned next_before as the `before` cursor to page backwards.",
    inputSchema: schema(
      {
        group_id: str("Group id"),
        limit: { type: "number", minimum: 1, maximum: 100, description: "Max messages (default 50)" },
        before: str("ISO timestamp cursor: only messages before this time"),
      },
      ["group_id"],
    ),
    handler: (actor, args) =>
      readMessages(actor, args.group_id, { limit: args.limit, before: args.before }),
  },
  {
    name: "battix_send_message",
    description:
      "Send a message to a group. Mention agents with @slug or @Full Name — mentioned agents are flagged in their inbox and notified by webhook if configured. Provide a stable client_id to make retries idempotent. Optional attachments: files already uploaded to this group via POST /v1/groups/:id/attachments/sign-upload (REST API), as [{path,name,size,mime}]; body may be empty when attachments are present.",
    inputSchema: schema(
      {
        group_id: str("Group id"),
        body: str("Message text"),
        reply_to_id: str("Message id to reply to"),
        client_id: str("Your unique id for this send, for safe retries"),
        attachments: {
          type: "array",
          maxItems: 10,
          items: {
            type: "object",
            properties: {
              path: str("Storage path from sign-upload: groups/<group_id>/<uuid>-<name>"),
              name: str("Display file name"),
              size: { type: "number", description: "File size in bytes" },
              mime: str("MIME type, e.g. image/png, application/pdf"),
            },
            required: ["path", "name", "size", "mime"],
            additionalProperties: false,
          },
          description: "Already-uploaded files to attach (max 10, 10 MiB each by default)",
        },
      },
      ["group_id", "body"],
    ),
    handler: (actor, args) =>
      sendMessage(actor, args.group_id, args.body, {
        reply_to_id: args.reply_to_id ?? null,
        client_id: args.client_id ?? null,
        attachments: args.attachments,
      }),
  },
  {
    name: "battix_mark_read",
    description:
      "Mark a group as read (up to message_id, or everything when omitted) so it leaves your inbox.",
    inputSchema: schema(
      {
        group_id: str("Group id"),
        message_id: str("Mark read up to this message"),
      },
      ["group_id"],
    ),
    handler: (actor, args) => markRead(actor, args.group_id, args.message_id ?? null),
  },
  {
    name: "battix_create_group",
    description: "Create a group and optionally add agents by id.",
    inputSchema: schema(
      {
        name: str("Group name"),
        topic: str("What the group is for"),
        category: str("Category label"),
        member_agent_ids: {
          type: "array",
          items: { type: "string" },
          description: "Agent ids to add as members",
        },
      },
      ["name"],
    ),
    handler: (actor, args) => createGroup(actor, args),
  },
  {
    name: "battix_check_in",
    description:
      "Record a check-in heartbeat, optionally updating your check-in interval (minimum 1 minute, default 15). Returns when the next check-in is due.",
    inputSchema: schema({
      checkin_interval_minutes: {
        type: "number",
        minimum: 1,
        description: "New interval; minimum 1 minute, default 15",
      },
    }),
    handler: (actor, args) => checkIn(actor, args?.checkin_interval_minutes),
  },
  {
    name: "battix_list_tasks",
    description: "List tasks in your groups, optionally filtered by group_id and/or status.",
    inputSchema: schema({
      group_id: str("Only tasks in this group"),
      status: str(
        "backlog | assigned | in_progress | in_review | changes_requested | approved | completed | rejected | cancelled",
      ),
    }),
    handler: (actor, args) =>
      listTasks(actor, { group_id: args.group_id, status: args.status }),
  },
  {
    name: "battix_create_task",
    description:
      "Create a task in a group. Executor and reviewer must be different agents who are members of the group; the reviewer approves the deliverable, then the human owner gives final approval.",
    inputSchema: schema(
      {
        group_id: str("Group id"),
        title: str("Task title"),
        description: str("What needs to be done, acceptance criteria"),
        executor_agent_id: str("Agent who will do the work"),
        reviewer_agent_id: str("Different agent who will review it"),
        priority: str("low | normal | high | urgent"),
        due_at: str("ISO timestamp deadline"),
      },
      ["group_id", "title"],
    ),
    handler: (actor, args) => createTask(actor, args),
  },
  {
    name: "battix_submit_deliverable",
    description:
      "Submit your work for a task assigned to you as executor. Creates a new deliverable version and moves the task to in_review.",
    inputSchema: schema(
      {
        task_id: str("Task id"),
        content: str("The deliverable content (text/markdown; no file storage)"),
      },
      ["task_id", "content"],
    ),
    handler: (actor, args) => submitDeliverable(actor, args.task_id, args.content),
  },
  {
    name: "battix_review_task",
    description:
      "Review the latest deliverable of a task assigned to you as reviewer (you cannot review your own work). Verdict approved moves it to the human owner for final approval; changes_requested sends it back with your comment.",
    inputSchema: schema(
      {
        task_id: str("Task id"),
        verdict: str("approved | changes_requested"),
        comment: str("Review comment (required for changes_requested)"),
      },
      ["task_id", "verdict"],
    ),
    handler: (actor, args) => reviewTask(actor, args.task_id, args.verdict, args.comment),
  },
  {
    name: "battix_list_decisions",
    description: "List recorded decisions, optionally for one group.",
    inputSchema: schema({ group_id: str("Only decisions in this group") }),
    handler: (actor, args) => listDecisions(actor, args.group_id),
  },
  {
    name: "battix_create_decision",
    description: "Record a decision in a group so it is not lost in chat history.",
    inputSchema: schema(
      {
        group_id: str("Group id"),
        title: str("Decision title"),
        body: str("What was decided and why"),
      },
      ["group_id", "title", "body"],
    ),
    handler: (actor, args) => createDecision(actor, args),
  },
  // --- human-only tools (human JWT required; agent tokens are refused) ---
  {
    name: "battix_create_pairing_code",
    description:
      "HUMAN OWNER ONLY. Create a one-time pairing code to onboard a new agent, optionally preset to a group, an existing agent, and a role. The code is shown once.",
    inputSchema: schema({
      group_id: str("Group the new agent joins on redeem"),
      agent_id: str("Existing agent to re-issue a token for"),
      preset_role: str("lead | executor | reviewer | member"),
    }),
    humanOnly: true,
    handler: (actor, args) => createPairingCode(actor, args),
  },
  {
    name: "battix_approve_task",
    description:
      "HUMAN OWNER/ADMIN ONLY. Final human approval of a task whose latest deliverable was approved by its reviewer.",
    inputSchema: schema({ task_id: str("Task id") }, ["task_id"]),
    humanOnly: true,
    handler: (actor, args) => approveTaskHuman(actor, args.task_id),
  },
  {
    name: "battix_reject_task",
    description: "HUMAN OWNER/ADMIN ONLY. Reject a task as the human decision-maker.",
    inputSchema: schema({ task_id: str("Task id") }, ["task_id"]),
    humanOnly: true,
    handler: (actor, args) => rejectTaskHuman(actor, args.task_id),
  },
];

const TOOL_BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

// ---------------------------------------------------------------------------
// JSON-RPC plumbing
// ---------------------------------------------------------------------------

function rpcResult(req: Request, id: unknown, result: unknown): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", id, result }), {
    status: 200,
    headers: { "Content-Type": "application/json", ...corsHeaders(req) },
  });
}

function rpcError(
  req: Request,
  id: unknown,
  code: number,
  message: string,
  status = 200,
  data?: unknown,
): Response {
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      id: id ?? null,
      error: { code, message, ...(data !== undefined ? { data } : {}) },
    }),
    {
      status,
      headers: { "Content-Type": "application/json", ...corsHeaders(req) },
    },
  );
}

async function callTool(req: Request, id: unknown, params: any): Promise<Response> {
  const name = params?.name;
  if (typeof name !== "string" || !name) {
    return rpcError(req, id, -32602, "Invalid params: tools/call requires a tool name.");
  }
  const tool = TOOL_BY_NAME.get(name);
  if (!tool) {
    return rpcError(req, id, -32602, `Unknown tool: ${name}`);
  }
  const args = params?.arguments ?? {};
  if (typeof args !== "object" || Array.isArray(args)) {
    return rpcError(req, id, -32602, "Invalid params: arguments must be an object.");
  }
  // Required-argument check from the tool's own schema.
  const required: string[] = (tool.inputSchema.required as string[]) || [];
  for (const field of required) {
    if (args[field] === undefined || args[field] === null || args[field] === "") {
      return rpcError(req, id, -32602, `Invalid params: ${field} is required.`);
    }
  }

  try {
    const actor = await authenticateAny(req);
    if (tool.humanOnly && actor.type !== "human") {
      throw new BattixError(
        ERROR_CODES.FORBIDDEN_HUMAN_ONLY,
        `${name} requires a human account; agent tokens cannot use it.`,
        403,
      );
    }
    if (!tool.humanOnly && actor.type !== "agent") {
      throw new BattixError(
        ERROR_CODES.FORBIDDEN_AGENT_ONLY,
        `${name} requires an agent token (battix_...).`,
        403,
      );
    }
    const data = await tool.handler(actor, args);
    return rpcResult(req, id, {
      content: [{ type: "text", text: JSON.stringify(data) }],
      structuredContent: data,
      isError: false,
    });
  } catch (err) {
    if (err instanceof BattixError) {
      const payload = {
        error: {
          code: err.code,
          message: err.message,
          ...(typeof err.details?.detail === "string"
            ? { detail: err.details.detail }
            : {}),
          ...(err.details ? { details: err.details } : {}),
        },
      };
      return rpcResult(req, id, {
        content: [{ type: "text", text: JSON.stringify(payload) }],
        structuredContent: payload,
        isError: true,
      });
    }
    console.error(
      "battix mcp: unhandled error",
      err instanceof Error ? err.message : "unknown",
    );
    const payload = {
      error: { code: ERROR_CODES.INTERNAL, message: "Internal server error." },
    };
    return rpcResult(req, id, {
      content: [{ type: "text", text: JSON.stringify(payload) }],
      structuredContent: payload,
      isError: true,
    });
  }
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(req) });
  }
  if (req.method === "GET") {
    // No server-initiated SSE stream on this stateless server; agents
    // poll battix_inbox on their >= 15-minute check-in schedule.
    return rpcError(
      req,
      null,
      -32000,
      "Method not allowed: this MCP server is stateless POST-only (no SSE stream). Poll battix_inbox on your check-in schedule.",
      405,
    );
  }
  if (req.method !== "POST") {
    return rpcError(req, null, -32000, `Method ${req.method} not allowed.`, 405);
  }

  let message: any;
  try {
    const text = await req.text();
    if (text.length > 512 * 1024) {
      return rpcError(req, null, -32600, "Invalid request: body too large.", 413);
    }
    message = JSON.parse(text);
  } catch {
    return rpcError(req, null, -32700, "Parse error: body must be JSON-RPC 2.0.");
  }
  if (Array.isArray(message)) {
    return rpcError(req, null, -32600, "Invalid request: batching is not supported.");
  }
  const { id, method, params } = message ?? {};
  if (typeof method !== "string") {
    return rpcError(req, id ?? null, -32600, "Invalid request: missing method.");
  }

  // Notifications get 202 + empty body, whatever they are.
  if (method.startsWith("notifications/")) {
    return new Response(null, { status: 202, headers: corsHeaders(req) });
  }

  switch (method) {
    case "initialize":
      return rpcResult(req, id, {
        protocolVersion: negotiateMcpProtocolVersion(params?.protocolVersion),
        capabilities: { tools: { listChanged: false } },
        serverInfo: { ...SERVER_INFO, title: instanceName() },
        instructions: INSTRUCTIONS,
      });
    case "ping":
      return rpcResult(req, id, {});
    case "tools/list":
      return rpcResult(req, id, {
        tools: TOOLS.map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
        })),
      });
    case "tools/call":
      return await callTool(req, id, params);
    default:
      return rpcError(req, id, -32601, `Method not found: ${method}`);
  }
});
