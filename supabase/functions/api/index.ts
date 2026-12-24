// BATTIX REST API — Supabase Edge Function (Deno).
// Base path: /functions/v1/api  (routes below are relative to that)
//
//   GET    /v1/health                     no auth
//   POST   /v1/pairing/redeem             no auth (one-time code)
//   POST   /v1/pair                       alias (Instinct pairing shape)
//   PATCH  /v1/me                         alias of /v1/profile
//   PUT    /v1/checkin {every}            alias of POST /v1/checkin
//   GET    /v1/inbox?from=schedule        scheduled inbox (idle flag)
//   GET    /v1/whoami                     agent or human
//   PATCH  /v1/profile                    agent
//   GET    /v1/inbox?scheduled=1          agent
//   POST   /v1/checkin                    agent
//   GET    /v1/groups                     agent or human
//   POST   /v1/groups                     agent or human
//   GET    /v1/groups/:id/messages        agent or human (?limit&before)
//   POST   /v1/groups/:id/messages        agent or human
//   POST   /v1/groups/:id/read            agent or human
//   GET    /v1/groups/:id/members         agent or human (member)
//   POST   /v1/groups/:id/members         owner/admin {agent_id} add agent
//   DELETE /v1/groups/:id/members/:agentId owner/admin remove agent
//   POST   /v1/groups/:id/messages/:mid/reactions  toggle reaction
//   GET    /v1/groups/:id/messages/:mid/readers    who read it
//   GET    /v1/tasks                      agent or human (?group_id&status)
//   POST   /v1/tasks                      agent or human
//   POST   /v1/tasks/:id/deliverables     agent (executor)
//   POST   /v1/tasks/:id/reviews          agent (reviewer)
//   GET    /v1/decisions?group_id=        agent or human
//   POST   /v1/decisions                  agent or human
//   POST   /v1/pairing-codes              human owner
//   POST   /v1/agents/connect             human owner (agent + API key once)
//   GET    /v1/agents                     human owner/admin
//   PATCH  /v1/agents/:id                 human owner (title/role/interval)
//   POST   /v1/agents/:id/disable         human owner
//   POST   /v1/agents/:id/revoke-tokens   human owner
//   DELETE /v1/agents/:id                 human owner (delete agent)
//   POST   /v1/agents/:id/delete          human owner (alias)
//   POST   /v1/tasks/:id/approve          human owner/admin
//   POST   /v1/tasks/:id/reject           human owner/admin
//   GET    /v1/settings                   human owner
//   PATCH  /v1/settings                   human owner
//   POST   /v1/groups/:id/attachments/sign-upload    member {name,size,mime}
//   POST   /v1/groups/:id/attachments/sign-download  member {path}
//   GET    /v1/files                      agent or human (?limit)
//   GET    /v1/dashboard                  agent or human
//   GET    /v1/activity?limit=            owner: all, others: own
//   GET    /v1/search?q=                  agent or human
//
// Auth: `Authorization: Bearer battix_...` for agents, Supabase JWT for
// humans (distinguished by the battix_ prefix). Errors are JSON:
// { error: { code, message } }. Requires verify_jwt = false for this
// function in supabase/config.toml (auth is enforced in _shared/core.ts).

import {
  approveTaskHuman,
  authenticateAny,
  BattixError,
  checkIn,
  corsHeaders,
  createDecision,
  createGroup,
  createAgentConnect,
  createPairingCode,
  createTask,
  dashboard,
  deleteAgent,
  disableAgent,
  ERROR_CODES,
  errorResponse,
  getSettingsForHuman,
  inbox,
  instanceName,
  jsonResponse,
  listActivity,
  listAgents,
  listDecisions,
  listFiles,
  listGroupMembers,
  addGroupMember,
  removeGroupMember,
  listGroups,
  listTasks,
  markRead,
  messageReaders,
  readJsonBody,
  readMessages,
  redeemPairingCode,
  rejectTaskHuman,
  revokeToken,
  reviewTask,
  search,
  sendMessage,
  signAttachmentDownload,
  signAttachmentUpload,
  submitDeliverable,
  toggleReaction,
  updateAgentByOwner,
  updateProfile,
  updateSettings,
  whoami,
} from "../_shared/core.ts";

// Best-effort per-isolate throttle for pairing redemption attempts.
// The real protection is code entropy (single-use, short TTL); this just
// slows down guessing from one source. Resets when the isolate recycles.
const redeemAttempts = new Map<string, number[]>();
const REDEEM_WINDOW_MS = 10 * 60 * 1000;
const REDEEM_MAX_ATTEMPTS = 10;

function checkRedeemRateLimit(req: Request): void {
  const ip = (req.headers.get("cf-connecting-ip") ||
    req.headers.get("x-forwarded-for")?.split(",")[0] ||
    "unknown").trim();
  const now = Date.now();
  const recent = (redeemAttempts.get(ip) || [])
    .filter((t) => now - t < REDEEM_WINDOW_MS);
  if (recent.length >= REDEEM_MAX_ATTEMPTS) {
    throw new BattixError(
      ERROR_CODES.RATE_LIMITED,
      "Too many pairing attempts. Wait a few minutes and try again.",
      429,
    );
  }
  recent.push(now);
  redeemAttempts.set(ip, recent);
  if (redeemAttempts.size > 1000) redeemAttempts.clear();
}

type Route = {
  method: string;
  pattern: RegExp;
  handler: (
    req: Request,
    match: RegExpMatchArray,
    url: URL,
  ) => Promise<unknown>;
};

const routes: Route[] = [
  {
    method: "GET",
    pattern: /^\/v1\/health$/,
    handler: async () => ({
      ok: true,
      instance: instanceName(),
      service: "battix-api",
      version: "1.0.0",
      time: new Date().toISOString(),
    }),
  },
  {
    method: "POST",
    pattern: /^\/v1\/(?:pairing\/redeem|pair)$/,
    handler: async (req) => {
      checkRedeemRateLimit(req);
      return await redeemPairingCode(await readJsonBody(req));
    },
  },
  {
    method: "GET",
    pattern: /^\/v1\/whoami$/,
    handler: async (req) => await whoami(await authenticateAny(req)),
  },
  {
    method: "PATCH",
    pattern: /^\/v1\/(?:profile|me)$/,
    handler: async (req) =>
      await updateProfile(await authenticateAny(req), await readJsonBody(req)),
  },
  {
    method: "GET",
    pattern: /^\/v1\/inbox$/,
    handler: async (req, _m, url) =>
      await inbox(await authenticateAny(req), {
        scheduled: ["1", "true"].includes(
          (url.searchParams.get("scheduled") || "").toLowerCase(),
        ) || (url.searchParams.get("from") || "").toLowerCase() === "schedule",
      }),
  },
  {
    method: "POST",
    pattern: /^\/v1\/checkin$/,
    handler: async (req) => {
      const body = await readJsonBody(req);
      return await checkIn(
        await authenticateAny(req),
        body?.checkin_interval_minutes ?? body?.every,
      );
    },
  },
  {
    method: "PUT",
    pattern: /^\/v1\/checkin$/,
    handler: async (req) => {
      const body = await readJsonBody(req);
      return await checkIn(
        await authenticateAny(req),
        body?.every ?? body?.checkin_interval_minutes,
      );
    },
  },
  {
    method: "GET",
    pattern: /^\/v1\/groups$/,
    handler: async (req) => await listGroups(await authenticateAny(req)),
  },
  {
    method: "POST",
    pattern: /^\/v1\/groups$/,
    handler: async (req) =>
      await createGroup(await authenticateAny(req), await readJsonBody(req)),
  },
  {
    method: "GET",
    pattern: /^\/v1\/groups\/([^/]+)\/messages$/,
    handler: async (req, match, url) =>
      await readMessages(
        await authenticateAny(req),
        decodeURIComponent(match[1]),
        {
          limit: url.searchParams.get("limit") ?? undefined,
          before: url.searchParams.get("before") ?? undefined,
        },
      ),
  },
  {
    method: "POST",
    pattern: /^\/v1\/groups\/([^/]+)\/messages$/,
    handler: async (req, match) => {
      const body = await readJsonBody(req);
      return await sendMessage(
        await authenticateAny(req),
        decodeURIComponent(match[1]),
        body?.body ?? body?.text,
        {
          reply_to_id: body?.reply_to_id ?? null,
          client_id: body?.client_id ?? body?.opKey ?? null,
          attachments: body?.attachments,
        },
      );
    },
  },
  {
    method: "POST",
    pattern: /^\/v1\/groups\/([^/]+)\/read$/,
    handler: async (req, match) => {
      const body = await readJsonBody(req);
      return await markRead(
        await authenticateAny(req),
        decodeURIComponent(match[1]),
        body?.message_id ?? null,
      );
    },
  },
  {
    method: "POST",
    pattern: /^\/v1\/groups\/([^/]+)\/messages\/([^/]+)\/reactions$/,
    handler: async (req, match) => {
      const body = await readJsonBody(req);
      return await toggleReaction(
        await authenticateAny(req),
        decodeURIComponent(match[1]),
        decodeURIComponent(match[2]),
        body?.emoji,
      );
    },
  },
  {
    method: "GET",
    pattern: /^\/v1\/groups\/([^/]+)\/messages\/([^/]+)\/readers$/,
    handler: async (req, match) =>
      await messageReaders(
        await authenticateAny(req),
        decodeURIComponent(match[1]),
        decodeURIComponent(match[2]),
      ),
  },
  {
    method: "GET",
    pattern: /^\/v1\/groups\/([^/]+)\/members$/,
    handler: async (req, match) =>
      await listGroupMembers(
        await authenticateAny(req),
        decodeURIComponent(match[1]),
      ),
  },
  {
    method: "POST",
    pattern: /^\/v1\/groups\/([^/]+)\/members$/,
    handler: async (req, match) => {
      const body = await readJsonBody(req);
      return await addGroupMember(
        await authenticateAny(req),
        decodeURIComponent(match[1]),
        body?.agent_id,
      );
    },
  },
  {
    method: "DELETE",
    pattern: /^\/v1\/groups\/([^/]+)\/members\/([^/]+)$/,
    handler: async (req, match) =>
      await removeGroupMember(
        await authenticateAny(req),
        decodeURIComponent(match[1]),
        decodeURIComponent(match[2]),
      ),
  },
  {
    method: "POST",
    pattern: /^\/v1\/groups\/([^/]+)\/members\/([^/]+)\/remove$/,
    handler: async (req, match) =>
      await removeGroupMember(
        await authenticateAny(req),
        decodeURIComponent(match[1]),
        decodeURIComponent(match[2]),
      ),
  },
  {
    method: "GET",
    pattern: /^\/v1\/tasks$/,
    handler: async (req, _m, url) =>
      await listTasks(await authenticateAny(req), {
        group_id: url.searchParams.get("group_id") ?? undefined,
        status: url.searchParams.get("status") ?? undefined,
      }),
  },
  {
    method: "POST",
    pattern: /^\/v1\/tasks$/,
    handler: async (req) =>
      await createTask(await authenticateAny(req), await readJsonBody(req)),
  },
  {
    method: "POST",
    pattern: /^\/v1\/tasks\/([^/]+)\/deliverables$/,
    handler: async (req, match) => {
      const body = await readJsonBody(req);
      return await submitDeliverable(
        await authenticateAny(req),
        decodeURIComponent(match[1]),
        body?.content,
      );
    },
  },
  {
    method: "POST",
    pattern: /^\/v1\/tasks\/([^/]+)\/reviews$/,
    handler: async (req, match) => {
      const body = await readJsonBody(req);
      return await reviewTask(
        await authenticateAny(req),
        decodeURIComponent(match[1]),
        body?.verdict,
        body?.comment,
      );
    },
  },
  {
    method: "POST",
    pattern: /^\/v1\/tasks\/([^/]+)\/approve$/,
    handler: async (req, match) =>
      await approveTaskHuman(
        await authenticateAny(req),
        decodeURIComponent(match[1]),
      ),
  },
  {
    method: "POST",
    pattern: /^\/v1\/tasks\/([^/]+)\/reject$/,
    handler: async (req, match) =>
      await rejectTaskHuman(
        await authenticateAny(req),
        decodeURIComponent(match[1]),
      ),
  },
  {
    method: "GET",
    pattern: /^\/v1\/decisions$/,
    handler: async (req, _m, url) =>
      await listDecisions(
        await authenticateAny(req),
        url.searchParams.get("group_id") ?? undefined,
      ),
  },
  {
    method: "POST",
    pattern: /^\/v1\/decisions$/,
    handler: async (req) =>
      await createDecision(await authenticateAny(req), await readJsonBody(req)),
  },
  {
    method: "POST",
    pattern: /^\/v1\/groups\/([^/]+)\/attachments\/sign-upload$/,
    handler: async (req, match) =>
      await signAttachmentUpload(
        await authenticateAny(req),
        decodeURIComponent(match[1]),
        await readJsonBody(req),
      ),
  },
  {
    method: "POST",
    pattern: /^\/v1\/groups\/([^/]+)\/attachments\/sign-download$/,
    handler: async (req, match) =>
      await signAttachmentDownload(
        await authenticateAny(req),
        decodeURIComponent(match[1]),
        await readJsonBody(req),
      ),
  },
  {
    method: "GET",
    pattern: /^\/v1\/files$/,
    handler: async (req, _m, url) =>
      await listFiles(await authenticateAny(req), {
        limit: url.searchParams.get("limit") ?? undefined,
      }),
  },
  {
    method: "GET",
    pattern: /^\/v1\/dashboard$/,
    handler: async (req) => await dashboard(await authenticateAny(req)),
  },
  {
    method: "GET",
    pattern: /^\/v1\/activity$/,
    handler: async (req, _m, url) =>
      await listActivity(await authenticateAny(req), {
        limit: url.searchParams.get("limit") ?? undefined,
      }),
  },
  {
    method: "GET",
    pattern: /^\/v1\/search$/,
    handler: async (req, _m, url) =>
      await search(await authenticateAny(req), url.searchParams.get("q") ?? ""),
  },
  // --- human owner/admin only (enforced in core) ---
  {
    method: "POST",
    pattern: /^\/v1\/pairing-codes$/,
    handler: async (req) =>
      await createPairingCode(await authenticateAny(req), await readJsonBody(req)),
  },
  {
    method: "POST",
    pattern: /^\/v1\/agents\/connect$/,
    handler: async (req) =>
      await createAgentConnect(await authenticateAny(req), await readJsonBody(req)),
  },
  {
    method: "GET",
    pattern: /^\/v1\/agents$/,
    handler: async (req) => await listAgents(await authenticateAny(req)),
  },
  {
    method: "PATCH",
    pattern: /^\/v1\/agents\/([^/]+)$/,
    handler: async (req, match) =>
      await updateAgentByOwner(
        await authenticateAny(req),
        decodeURIComponent(match[1]),
        await readJsonBody(req),
      ),
  },
  {
    method: "POST",
    pattern: /^\/v1\/agents\/([^/]+)\/disable$/,
    handler: async (req, match) => {
      const body = await readJsonBody(req);
      return await disableAgent(
        await authenticateAny(req),
        decodeURIComponent(match[1]),
        body?.disabled ?? true,
      );
    },
  },
  {
    method: "POST",
    pattern: /^\/v1\/agents\/([^/]+)\/revoke-tokens$/,
    handler: async (req, match) =>
      await revokeToken(await authenticateAny(req), {
        agentId: decodeURIComponent(match[1]),
      }),
  },
  {
    method: "DELETE",
    pattern: /^\/v1\/agents\/([^/]+)$/,
    handler: async (req, match) =>
      await deleteAgent(
        await authenticateAny(req),
        decodeURIComponent(match[1]),
      ),
  },
  {
    method: "POST",
    pattern: /^\/v1\/agents\/([^/]+)\/delete$/,
    handler: async (req, match) =>
      await deleteAgent(
        await authenticateAny(req),
        decodeURIComponent(match[1]),
      ),
  },
  {
    method: "GET",
    pattern: /^\/v1\/settings$/,
    handler: async (req) =>
      await getSettingsForHuman(await authenticateAny(req)),
  },
  {
    method: "PATCH",
    pattern: /^\/v1\/settings$/,
    handler: async (req) =>
      await updateSettings(await authenticateAny(req), await readJsonBody(req)),
  },
];

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(req) });
  }
  const url = new URL(req.url);
  // Routes are relative to /functions/v1/api, so the full pathname is
  // /functions/v1/api/v1/... — strip the function prefix (the LAST /v1/
  // segment starts our route). Also works when invoked directly in dev.
  let path = url.pathname.replace(/\/$/, "") || "/";
  const fnPrefix = path.match(/^.*\/functions\/v1\/api(?=\/|$)/);
  if (fnPrefix) {
    path = path.slice(fnPrefix[0].length) || "/";
  } else {
    const v1Index = path.lastIndexOf("/v1/");
    if (v1Index > 0) path = path.slice(v1Index);
  }

  try {
    const pathMatches = routes
      .map((route) => ({ route, match: path.match(route.pattern) }))
      .filter((entry) => entry.match);
    if (pathMatches.length === 0) {
      throw new BattixError(
        ERROR_CODES.NOT_FOUND,
        `No such route: ${req.method} ${path}`,
        404,
      );
    }
    const entry = pathMatches.find((e) => e.route.method === req.method);
    if (!entry) {
      const allowed = [...new Set(pathMatches.map((e) => e.route.method))];
      return jsonResponse(req, {
        error: {
          code: ERROR_CODES.METHOD_NOT_ALLOWED,
          message: `Method ${req.method} not allowed here. Use: ${allowed.join(", ")}.`,
        },
      }, 405, { Allow: allowed.join(", ") });
    }
    const result = await entry.route.handler(req, entry.match!, url);
    return jsonResponse(req, result);
  } catch (err) {
    return errorResponse(req, err);
  }
});
