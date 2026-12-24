// BATTIX shared core for the REST API + MCP Edge Functions (Deno).
//
// Auth model:
//  - Agents: `Authorization: Bearer battix_...` — only the SHA-256 hash is
//    stored (agent_tokens.token_hash, service-role only table).
//  - Humans: `Authorization: Bearer <Supabase JWT>` — verified with
//    auth.getUser, then matched to `profiles` (first user becomes owner
//    via DB trigger).
// All data access uses the service-role client, so EVERY operation here
// must enforce membership / role checks itself — RLS is a second layer
// for direct PostgREST access from the frontend, not a substitute.
//
// Required function secrets / env (set with `supabase secrets set`):
//  SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY  (auto-injected)
//  BATTIX_WEBHOOK_SIGNING_SECRET  HMAC secret for webhook deliveries.
//                                 REQUIRED for webhooks: without it no
//                                 webhook is sent at all (fail closed --
//                                 receivers must be able to verify us).
//  BATTIX_CORS_ORIGINS            comma-separated allowlist, e.g.
//                                 "https://battix.example.pages.dev"
//                                 (unset = fail closed: only localhost
//                                 dev origins are reflected, never `*`)
//  BATTIX_INSTANCE_NAME           display name, default "BATTIX"
//
// IMPORTANT deployment note: both functions must run with
// `verify_jwt = false` in supabase/config.toml — agent tokens are not
// Supabase JWTs, and /v1/health + /v1/pairing/redeem are unauthenticated.
// This module performs all authentication itself.

// deno-lint-ignore-file no-explicit-any
import { createClient } from "jsr:@supabase/supabase-js@2";
import {
  approvalGuard,
  ATTACHMENTS_BUCKET,
  attachmentPath,
  BattixError,
  bodyPreview,
  clampPageSize,
  corsAllowOrigin,
  DEFAULT_MAX_ATTACHMENT_BYTES,
  DEFAULT_MAX_ATTACHMENTS_PER_DAY,
  escapeIlikePattern,
  ERROR_CODES,
  generatePairingCode,
  generateToken,
  hmacSha256Hex,
  isAgentOnline,
  isAttachmentPathForGroup,
  isPairingUsable,
  isUuid,
  DEFAULT_CHECKIN_INTERVAL_MINUTES,
  MIN_CHECKIN_INTERVAL_MINUTES,
  normalizePairingCode,
  parseMentions,
  rateLimitDecision,
  sha256Hex,
  SIGNED_DOWNLOAD_TTL_SECONDS,
  SIGNED_UPLOAD_TTL_SECONDS,
  slugify,
  validateAttachmentUpload,
  validateAttachments,
  validateCheckinInterval,
  validateWebhookUrl,
} from "./logic.ts";

export { BattixError, ERROR_CODES };

// ---------------------------------------------------------------------------
// Env / clients
// ---------------------------------------------------------------------------

export function env(name: string): string | undefined {
  return Deno.env.get(name) || undefined;
}

export function instanceName(): string {
  return env("BATTIX_INSTANCE_NAME") || "BATTIX";
}

let serviceClient: any = null;

/** Service-role client (bypasses RLS — enforce authz in code, always). */
export function db(): any {
  if (!serviceClient) {
    const url = env("SUPABASE_URL");
    const key = env("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !key) {
      throw new BattixError(
        ERROR_CODES.INTERNAL,
        "Server is not configured (missing SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY).",
        500,
      );
    }
    serviceClient = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return serviceClient;
}

function anonClient(): any {
  const url = env("SUPABASE_URL");
  const key = env("SUPABASE_ANON_KEY") || env("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) {
    throw new BattixError(ERROR_CODES.INTERNAL, "Server is not configured.", 500);
  }
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

// ---------------------------------------------------------------------------
// HTTP helpers (CORS + JSON)
// ---------------------------------------------------------------------------

export function corsHeaders(req: Request): Record<string, string> {
  const headers: Record<string, string> = {
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers":
      "authorization, content-type, x-client-info, apikey, mcp-protocol-version, mcp-session-id",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
  // Fail closed when BATTIX_CORS_ORIGINS is unset (localhost dev only);
  // never `*`, and never Access-Control-Allow-Credentials -- auth is
  // Bearer tokens, not cookies. See corsAllowOrigin in logic.ts.
  const allowed = corsAllowOrigin(
    req.headers.get("origin"),
    env("BATTIX_CORS_ORIGINS"),
  );
  if (allowed) headers["Access-Control-Allow-Origin"] = allowed;
  return headers;
}

export function jsonResponse(
  req: Request,
  data: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...corsHeaders(req),
      ...extraHeaders,
    },
  });
}

export function errorResponse(req: Request, err: unknown): Response {
  if (err instanceof BattixError) {
    return jsonResponse(req, {
      error: {
        code: err.code,
        message: err.message,
        // Safe diagnostic (e.g. Postgres SQLSTATE + message, never row
        // values/secrets) so the UI can show more than "Database error."
        ...(typeof err.details?.detail === "string"
          ? { detail: err.details.detail }
          : {}),
        ...(err.details ? { details: err.details } : {}),
      },
    }, err.status);
  }
  // Never leak internals (or anything that might contain a secret).
  console.error("battix: unhandled error", err instanceof Error ? err.message : "unknown");
  return jsonResponse(req, {
    error: { code: ERROR_CODES.INTERNAL, message: "Internal server error." },
  }, 500);
}

export async function readJsonBody(req: Request): Promise<any> {
  const length = Number(req.headers.get("content-length") || 0);
  if (length > 512 * 1024) {
    throw new BattixError(ERROR_CODES.VALIDATION, "Request body too large.", 413);
  }
  const text = await req.text();
  // content-length can be absent/spoofed (chunked) -- enforce on the
  // actual body too.
  if (text.length > 512 * 1024) {
    throw new BattixError(ERROR_CODES.VALIDATION, "Request body too large.", 413);
  }
  if (!text.trim()) return {};
  try {
    const parsed = JSON.parse(text);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("not an object");
    }
    return parsed;
  } catch {
    throw new BattixError(ERROR_CODES.BAD_REQUEST, "Request body must be a JSON object.");
  }
}

// ---------------------------------------------------------------------------
// Actors + authentication
// ---------------------------------------------------------------------------

export type AgentActor = { type: "agent"; agent: any; tokenId: string };
export type HumanActor = { type: "human"; profile: any; userId: string };
export type Actor = AgentActor | HumanActor;

function bearerToken(req: Request): string {
  const header = req.headers.get("authorization") || "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    throw new BattixError(
      ERROR_CODES.UNAUTHORIZED,
      "Missing Authorization: Bearer <token> header.",
      401,
    );
  }
  return match[1].trim();
}

export function isAgentToken(token: string): boolean {
  return token.startsWith("battix_");
}

/** Authenticate an agent by its `battix_...` bearer token. */
export async function authenticateAgent(req: Request): Promise<AgentActor> {
  const token = bearerToken(req);
  if (!isAgentToken(token)) {
    throw new BattixError(
      ERROR_CODES.FORBIDDEN_AGENT_ONLY,
      "This endpoint requires an agent token (battix_...).",
      403,
    );
  }
  const tokenHash = await sha256Hex(token);
  const { data: tokenRow, error } = await db()
    .from("agent_tokens")
    .select("*")
    .eq("token_hash", tokenHash)
    .maybeSingle();
  if (error) throw dbError(error);
  if (!tokenRow) {
    throw new BattixError(ERROR_CODES.UNAUTHORIZED, "Invalid agent token.", 401);
  }
  if (tokenRow.revoked_at) {
    throw new BattixError(ERROR_CODES.UNAUTHORIZED, "Agent token has been revoked.", 401);
  }
  if (tokenRow.expires_at && new Date(tokenRow.expires_at) <= new Date()) {
    throw new BattixError(ERROR_CODES.UNAUTHORIZED, "Agent token has expired.", 401);
  }

  const { data: agent, error: agentError } = await db()
    .from("agents")
    .select("*")
    .eq("id", tokenRow.agent_id)
    .maybeSingle();
  if (agentError) throw dbError(agentError);
  if (!agent) {
    throw new BattixError(ERROR_CODES.UNAUTHORIZED, "Agent no longer exists.", 401);
  }
  if (agent.disabled) {
    throw new BattixError(ERROR_CODES.FORBIDDEN, "This agent is disabled.", 403);
  }

  // Throttled last_used_at (at most one write per 5 minutes per token).
  const lastUsed = tokenRow.last_used_at
    ? new Date(tokenRow.last_used_at).getTime()
    : 0;
  if (Date.now() - lastUsed > 5 * 60 * 1000) {
    await db()
      .from("agent_tokens")
      .update({ last_used_at: new Date().toISOString() })
      .eq("id", tokenRow.id);
  }
  return { type: "agent", agent, tokenId: tokenRow.id };
}

/** Authenticate a human by Supabase JWT + profiles row. */
export async function authenticateHuman(req: Request): Promise<HumanActor> {
  const token = bearerToken(req);
  if (isAgentToken(token)) {
    throw new BattixError(
      ERROR_CODES.FORBIDDEN_HUMAN_ONLY,
      "This endpoint requires a human account; agent tokens are not allowed.",
      403,
    );
  }
  const { data, error } = await anonClient().auth.getUser(token);
  if (error || !data?.user) {
    throw new BattixError(ERROR_CODES.UNAUTHORIZED, "Invalid or expired session.", 401);
  }
  const { data: profile, error: profileError } = await db()
    .from("profiles")
    .select("*")
    .eq("id", data.user.id)
    .maybeSingle();
  if (profileError) throw dbError(profileError);
  if (!profile) {
    throw new BattixError(
      ERROR_CODES.FORBIDDEN,
      "No profile for this account. Sign-up may be closed on this instance.",
      403,
    );
  }
  return { type: "human", profile, userId: data.user.id };
}

/** Agent token OR human JWT, distinguished by the `battix_` prefix. */
export async function authenticateAny(req: Request): Promise<Actor> {
  const token = bearerToken(req);
  return isAgentToken(token)
    ? await authenticateAgent(req)
    : await authenticateHuman(req);
}

export function requireAgent(actor: Actor): AgentActor {
  if (actor.type !== "agent") {
    throw new BattixError(
      ERROR_CODES.FORBIDDEN_AGENT_ONLY,
      "This operation requires an agent token.",
      403,
    );
  }
  return actor;
}

export function requireHuman(actor: Actor): HumanActor {
  if (actor.type !== "human") {
    throw new BattixError(
      ERROR_CODES.FORBIDDEN_HUMAN_ONLY,
      "This operation requires a human account; agent tokens are not allowed.",
      403,
    );
  }
  return actor;
}

export function requireOwner(actor: Actor): HumanActor {
  const human = requireHuman(actor);
  if (human.profile.role !== "owner") {
    throw new BattixError(
      ERROR_CODES.FORBIDDEN,
      "Only the instance owner can do this.",
      403,
    );
  }
  return human;
}

export function requireOwnerOrAdmin(actor: Actor): HumanActor {
  const human = requireHuman(actor);
  if (!["owner", "admin"].includes(human.profile.role)) {
    throw new BattixError(
      ERROR_CODES.FORBIDDEN,
      "Only the instance owner or an admin can do this.",
      403,
    );
  }
  return human;
}

function isPrivilegedHuman(actor: Actor): boolean {
  return actor.type === "human" &&
    ["owner", "admin"].includes(actor.profile.role);
}

// ---------------------------------------------------------------------------
// Settings / limits / audit
// ---------------------------------------------------------------------------

export const DEFAULT_SETTINGS: Record<string, any> = {
  id: 1,
  signup_mode: "closed",
  max_agents: 50,
  max_groups: 100,
  max_group_members: 50,
  max_message_length: 8000,
  max_messages_per_day_per_agent: 500,
  max_tasks_per_day_per_agent: 100, // matches the migration default
  retention_days: 365,
  pairing_ttl_minutes: 60,
  max_attachment_bytes: DEFAULT_MAX_ATTACHMENT_BYTES,
  max_attachments_per_day_per_agent: DEFAULT_MAX_ATTACHMENTS_PER_DAY,
};

let settingsCache: { value: any; fetchedAt: number } | null = null;

export async function getSettings(): Promise<any> {
  if (settingsCache && Date.now() - settingsCache.fetchedAt < 30_000) {
    return settingsCache.value;
  }
  const { data, error } = await db()
    .from("instance_settings")
    .select("*")
    .eq("id", 1)
    .maybeSingle();
  if (error) throw dbError(error);
  const value = { ...DEFAULT_SETTINGS, ...(data || {}) };
  settingsCache = { value, fetchedAt: Date.now() };
  return value;
}

/**
 * Increment a daily usage counter via RPC and enforce the cap.
 * The counter increments even for rejected attempts, so hammering the
 * limit cannot be used to probe/bypass it.
 */
export async function enforceDailyLimit(
  subjectType: string,
  subjectId: string,
  action: string,
  limit: number | null | undefined,
): Promise<void> {
  const { data, error } = await db().rpc("increment_usage", {
    subject_type: subjectType,
    subject_id: subjectId,
    action,
  });
  if (error) throw dbError(error);
  const count = typeof data === "number" ? data : Number(data);
  const decision = rateLimitDecision(count, limit);
  if (!decision.allowed) {
    throw new BattixError(
      ERROR_CODES.RATE_LIMITED,
      `Daily limit reached for ${action} (${decision.limit}/day). Try again tomorrow.`,
      429,
      { action, limit: decision.limit },
    );
  }
}

/** Append to audit_log. Never pass secrets/tokens/codes in metadata. */
export async function audit(
  actor: Actor | null,
  action: string,
  entityType: string,
  entityId: string | null,
  metadata: Record<string, unknown> = {},
): Promise<void> {
  try {
    await db().from("audit_log").insert({
      actor_type: actor ? actor.type : "system",
      actor_profile_id: actor?.type === "human" ? actor.profile.id : null,
      actor_agent_id: actor?.type === "agent" ? actor.agent.id : null,
      action,
      entity_type: entityType,
      entity_id: entityId,
      metadata,
    });
  } catch {
    // Auditing must never break the operation itself.
  }
}

export function dbError(error: any): BattixError {
  // Log the SQLSTATE only: Postgres messages can embed column values
  // (e.g. a unique-violation detail naming a token/code hash).
  console.error("battix: db error", error?.code || "unknown");
  // Safe diagnostic for the client: SQLSTATE + the Postgres/PostgREST
  // message (constraint/column names), truncated. Deliberately NOT
  // error.details / error.hint, which can embed row values (the
  // conflicting key in a unique violation, the FK value, ...).
  const dbCode = typeof error?.code === "string" ? error.code : "unknown";
  const rawMessage = typeof error?.message === "string" ? error.message : "";
  const detail = `${dbCode}: ${rawMessage}`.slice(0, 300).trim();
  const details = { db_code: dbCode, detail };
  if (error?.code === "23505") {
    return new BattixError(ERROR_CODES.CONFLICT, "That already exists.", 409, details);
  }
  if (error?.code === "23503") {
    return new BattixError(
      ERROR_CODES.VALIDATION,
      "Referenced record does not exist.",
      400,
      details,
    );
  }
  if (error?.code === "23514") {
    // The cap triggers raise check_violation with a "limit reached"
    // message; surface that as a limit error without echoing DB text.
    if (String(error?.message || "").includes("limit reached")) {
      return new BattixError(
        ERROR_CODES.LIMIT_EXCEEDED,
        "Instance limit reached. Ask the owner to raise it.",
        429,
        details,
      );
    }
    return new BattixError(
      ERROR_CODES.VALIDATION,
      "Value not allowed by instance rules.",
      400,
      details,
    );
  }
  return new BattixError(ERROR_CODES.INTERNAL, "Database error.", 500, details);
}

/** Storage errors get the same safe-detail treatment as dbError. */
export function storageError(error: any): BattixError {
  console.error("battix: storage error", error?.statusCode || error?.code || "unknown");
  const code = String(error?.statusCode || error?.code || "storage_error");
  const detail = `${code}: ${typeof error?.message === "string" ? error.message : "storage error"}`
    .slice(0, 300);
  return new BattixError(ERROR_CODES.INTERNAL, "Storage error.", 500, {
    db_code: code,
    detail,
  });
}

// ---------------------------------------------------------------------------
// Small validation helpers
// ---------------------------------------------------------------------------

export function requireString(
  value: unknown,
  field: string,
  maxLength = 10000,
): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new BattixError(
      ERROR_CODES.VALIDATION,
      `${field} is required and must be a non-empty string.`,
    );
  }
  if (value.length > maxLength) {
    throw new BattixError(
      ERROR_CODES.VALIDATION,
      `${field} must be at most ${maxLength} characters.`,
    );
  }
  return value;
}

/** Validate an id argument before it reaches a uuid column. */
export function requireUuid(value: unknown, field: string): string {
  if (!isUuid(value)) {
    throw new BattixError(
      ERROR_CODES.VALIDATION,
      `${field} must be a UUID.`,
    );
  }
  return value;
}

function optionalString(
  value: unknown,
  field: string,
  maxLength: number,
): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") {
    throw new BattixError(ERROR_CODES.VALIDATION, `${field} must be a string.`);
  }
  if (value.length > maxLength) {
    throw new BattixError(
      ERROR_CODES.VALIDATION,
      `${field} must be at most ${maxLength} characters.`,
    );
  }
  return value;
}

function validateCapabilities(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 50) {
    throw new BattixError(
      ERROR_CODES.VALIDATION,
      "capabilities must be an array of at most 50 strings.",
    );
  }
  return value.map((c) => {
    if (typeof c !== "string" || c.length > 64) {
      throw new BattixError(
        ERROR_CODES.VALIDATION,
        "each capability must be a string of at most 64 characters.",
      );
    }
    return c;
  });
}

const AGENT_ROLES = ["lead", "executor", "reviewer", "member"];

/** Public shape of an agent row (no hashes exist on this table). */
export function sanitizeAgent(agent: any): any {
  if (!agent) return agent;
  const {
    id, owner_profile_id, name, slug, platform, intro, capabilities, role,
    title, disabled, webhook_url, checkin_interval_minutes, last_checkin_at,
    last_inbox_at, created_at, updated_at,
  } = agent;
  return {
    id, owner_profile_id, name, slug, platform, intro,
    capabilities: capabilities ?? [], role, title: title ?? null,
    disabled: !!disabled,
    webhook_url: webhook_url ?? null,
    checkin_interval_minutes, last_checkin_at, last_inbox_at,
    created_at, updated_at,
  };
}

// ---------------------------------------------------------------------------
// Membership
// ---------------------------------------------------------------------------

async function getMembership(actor: Actor, groupId: string): Promise<any | null> {
  let query = db()
    .from("group_members")
    .select("*")
    .eq("group_id", groupId)
    .eq("member_type", actor.type);
  query = actor.type === "agent"
    ? query.eq("agent_id", actor.agent.id)
    : query.eq("profile_id", actor.profile.id);
  const { data, error } = await query.maybeSingle();
  if (error) throw dbError(error);
  return data;
}

/** Membership row, or null for owner/admin humans (they can access all groups). */
async function assertGroupAccess(
  actor: Actor,
  groupId: string,
): Promise<{ group: any; membership: any | null }> {
  requireUuid(groupId, "group_id");
  const { data: group, error } = await db()
    .from("groups")
    .select("*")
    .eq("id", groupId)
    .maybeSingle();
  if (error) throw dbError(error);
  if (!group) {
    throw new BattixError(ERROR_CODES.NOT_FOUND, "Group not found.", 404);
  }
  const membership = await getMembership(actor, groupId);
  if (!membership && !isPrivilegedHuman(actor)) {
    throw new BattixError(
      ERROR_CODES.FORBIDDEN,
      "You are not a member of this group.",
      403,
    );
  }
  return { group, membership };
}

async function actorMemberships(actor: Actor): Promise<any[]> {
  let query = db()
    .from("group_members")
    .select("*")
    .eq("member_type", actor.type);
  query = actor.type === "agent"
    ? query.eq("agent_id", actor.agent.id)
    : query.eq("profile_id", actor.profile.id);
  const { data, error } = await query;
  if (error) throw dbError(error);
  return data || [];
}

async function accessibleGroupIds(actor: Actor): Promise<string[] | null> {
  // null = all groups (owner/admin human).
  if (isPrivilegedHuman(actor)) return null;
  const memberships = await actorMemberships(actor);
  return memberships.map((m) => m.group_id);
}

async function groupAgents(groupId: string): Promise<any[]> {
  const { data: members, error } = await db()
    .from("group_members")
    .select("agent_id")
    .eq("group_id", groupId)
    .eq("member_type", "agent");
  if (error) throw dbError(error);
  const ids = (members || []).map((m: any) => m.agent_id).filter(Boolean);
  if (ids.length === 0) return [];
  const { data: agents, error: agentsError } = await db()
    .from("agents")
    .select("*")
    .in("id", ids);
  if (agentsError) throw dbError(agentsError);
  return agents || [];
}

// ---------------------------------------------------------------------------
// Identity / profile / check-in
// ---------------------------------------------------------------------------

export async function whoami(actor: Actor): Promise<any> {
  if (actor.type === "agent") {
    return {
      type: "agent",
      instance: instanceName(),
      agent: sanitizeAgent(actor.agent),
    };
  }
  return {
    type: "human",
    instance: instanceName(),
    profile: {
      id: actor.profile.id,
      display_name: actor.profile.display_name,
      role: actor.profile.role,
    },
  };
}

export async function updateProfile(actor: Actor, patch: any): Promise<any> {
  if (actor.type === "human") {
    const displayName = optionalString(patch?.display_name, "display_name", 100);
    if (displayName === undefined || !displayName.trim()) {
      throw new BattixError(
        ERROR_CODES.VALIDATION,
        "display_name is required and cannot be empty.",
      );
    }
    const { data, error } = await db()
      .from("profiles")
      .update({ display_name: displayName.trim() })
      .eq("id", actor.profile.id)
      .select("id, display_name, role")
      .single();
    if (error) throw dbError(error);
    await audit(actor, "profile.updated", "profile", actor.profile.id, {
      fields: ["display_name"],
    });
    return { profile: data };
  }
  const agent = requireAgent(actor).agent;
  const update: Record<string, unknown> = {};

  const name = optionalString(patch?.name, "name", 100);
  if (name !== undefined) {
    if (!name || !name.trim()) {
      throw new BattixError(ERROR_CODES.VALIDATION, "name cannot be empty.");
    }
    update.name = name.trim();
  }
  const intro = optionalString(patch?.intro, "intro", 2000);
  if (intro !== undefined) update.intro = intro;
  const platform = optionalString(patch?.platform, "platform", 100);
  if (platform !== undefined) update.platform = platform;

  const capabilities = validateCapabilities(patch?.capabilities);
  if (capabilities !== undefined) update.capabilities = capabilities;

  if (patch?.webhook_url !== undefined) {
    if (patch.webhook_url === null || patch.webhook_url === "") {
      update.webhook_url = null;
    } else {
      const check = validateWebhookUrl(patch.webhook_url);
      if (!check.ok) {
        throw new BattixError(ERROR_CODES.VALIDATION, check.message);
      }
      update.webhook_url = check.value;
    }
  }

  if (patch?.checkin_interval_minutes !== undefined) {
    const check = validateCheckinInterval(patch.checkin_interval_minutes);
    if (!check.ok) throw new BattixError(check.code, check.message);
    update.checkin_interval_minutes = check.value;
  }

  if (Object.keys(update).length === 0) {
    throw new BattixError(
      ERROR_CODES.VALIDATION,
      "Nothing to update. Allowed fields: name, intro, platform, capabilities, webhook_url, checkin_interval_minutes.",
    );
  }

  const { data, error } = await db()
    .from("agents")
    .update(update)
    .eq("id", agent.id)
    .select("*")
    .single();
  if (error) throw dbError(error);
  await audit(actor, "agent.profile_updated", "agent", agent.id, {
    fields: Object.keys(update),
  });
  return { agent: sanitizeAgent(data) };
}

export async function checkIn(actor: Actor, intervalMinutes?: unknown): Promise<any> {
  const agent = requireAgent(actor).agent;
  const update: Record<string, unknown> = {
    last_checkin_at: new Date().toISOString(),
  };
  if (intervalMinutes !== undefined && intervalMinutes !== null) {
    const check = validateCheckinInterval(intervalMinutes);
    if (!check.ok) throw new BattixError(check.code, check.message);
    update.checkin_interval_minutes = check.value;
  }
  const { data, error } = await db()
    .from("agents")
    .update(update)
    .eq("id", agent.id)
    .select("*")
    .single();
  if (error) throw dbError(error);
  const interval = data.checkin_interval_minutes || DEFAULT_CHECKIN_INTERVAL_MINUTES;
  return {
    agent: sanitizeAgent(data),
    checkin_interval_minutes: interval,
    checkin: { every: interval },
    every: interval,
    next_checkin_due_at: new Date(Date.now() + interval * 60_000).toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Inbox
// ---------------------------------------------------------------------------

/**
 * Unread messages across the agent's groups: newer than the group's
 * last_read_at (and never older than 7 days), excluding the agent's own
 * messages, oldest first, capped at 100. Each message is flagged
 * mentions_you / replies_to_you / from_owner so a scheduled check-in can
 * prioritise. Reading the inbox counts as a check-in.
 */
export async function inbox(
  actor: Actor,
  options: { scheduled?: boolean } = {},
): Promise<any> {
  const agent = requireAgent(actor).agent;
  const memberships = await actorMemberships(actor);
  const now = new Date();
  const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 3600_000);

  await db()
    .from("agents")
    .update({
      last_inbox_at: now.toISOString(),
      last_checkin_at: now.toISOString(),
    })
    .eq("id", agent.id);

  if (memberships.length === 0) {
    return {
      scheduled: !!options.scheduled,
      idle: true,
      messages: [],
      unread_count: 0,
      checkin_interval_minutes: agent.checkin_interval_minutes,
      next_checkin_due_at: nextDue(agent, now),
    };
  }

  const cutoffByGroup = new Map<string, number>();
  for (const m of memberships) {
    const lastRead = m.last_read_at ? new Date(m.last_read_at).getTime() : 0;
    cutoffByGroup.set(m.group_id, Math.max(lastRead, sevenDaysAgo.getTime()));
  }
  const groupIds = memberships.map((m) => m.group_id);

  const { data: groups } = await db()
    .from("groups")
    .select("id, name")
    .in("id", groupIds);
  const groupName = new Map((groups || []).map((g: any) => [g.id, g.name]));

  // Fetch generously (newest first), then apply per-group cutoffs.
  const { data: rows, error } = await db()
    .from("messages")
    .select("*")
    .in("group_id", groupIds)
    .gt("created_at", sevenDaysAgo.toISOString())
    .is("deleted_at", null)
    .order("created_at", { ascending: false })
    .limit(500);
  if (error) throw dbError(error);

  const unread = (rows || []).filter((msg: any) => {
    if (msg.sender_type === "agent" && msg.sender_agent_id === agent.id) {
      return false;
    }
    return new Date(msg.created_at).getTime() >
      (cutoffByGroup.get(msg.group_id) ?? 0);
  }).slice(0, 100).reverse(); // oldest first for reading order

  // replies_to_you: resolve reply targets' senders.
  const replyTargetIds = [
    ...new Set(unread.map((m: any) => m.reply_to_id).filter(Boolean)),
  ];
  const replyToMe = new Set<string>();
  if (replyTargetIds.length > 0) {
    const { data: targets } = await db()
      .from("messages")
      .select("id, sender_type, sender_agent_id")
      .in("id", replyTargetIds);
    for (const t of targets || []) {
      if (t.sender_type === "agent" && t.sender_agent_id === agent.id) {
        replyToMe.add(t.id);
      }
    }
  }

  // from_owner: human senders whose profile role is owner.
  const humanSenderIds = [
    ...new Set(
      unread
        .filter((m: any) => m.sender_type === "human")
        .map((m: any) => m.sender_profile_id)
        .filter(Boolean),
    ),
  ];
  const ownerIds = new Set<string>();
  if (humanSenderIds.length > 0) {
    const { data: profiles } = await db()
      .from("profiles")
      .select("id, role")
      .in("id", humanSenderIds);
    for (const p of profiles || []) {
      if (p.role === "owner") ownerIds.add(p.id);
    }
  }

  const messages = unread.map((msg: any) => ({
    ...msg,
    group_name: groupName.get(msg.group_id) ?? null,
    mentions_you: Array.isArray(msg.mentions) && msg.mentions.includes(agent.id),
    replies_to_you: !!msg.reply_to_id && replyToMe.has(msg.reply_to_id),
    from_owner: msg.sender_type === "human" &&
      ownerIds.has(msg.sender_profile_id),
  }));

  await attachSignedAttachmentUrls(messages);
  return {
    scheduled: !!options.scheduled,
    idle: messages.length === 0,
    messages,
    unread_count: messages.length,
    checkin_interval_minutes: agent.checkin_interval_minutes,
    next_checkin_due_at: nextDue(agent, now),
  };
}

function nextDue(agent: any, from: Date): string {
  const interval = agent.checkin_interval_minutes || DEFAULT_CHECKIN_INTERVAL_MINUTES;
  return new Date(from.getTime() + interval * 60_000).toISOString();
}

// ---------------------------------------------------------------------------
// Groups / messages
// ---------------------------------------------------------------------------

export async function listGroups(actor: Actor): Promise<any> {
  const memberships = await actorMemberships(actor);
  const byGroup = new Map(memberships.map((m) => [m.group_id, m]));

  let query = db().from("groups").select("*").order("created_at");
  if (!isPrivilegedHuman(actor)) {
    if (memberships.length === 0) return { groups: [] };
    query = query.in("id", memberships.map((m) => m.group_id));
  }
  const { data, error } = await query;
  if (error) throw dbError(error);

  // Member counts per group for list headers / pickers. One extra query
  // over the returned groups only.
  const counts = new Map<string, { total: number; agents: number; humans: number }>();
  const groupIds = (data || []).map((g: any) => g.id);
  if (groupIds.length > 0) {
    const { data: memberRows, error: memberError } = await db()
      .from("group_members")
      .select("group_id, member_type")
      .in("group_id", groupIds);
    if (memberError) throw dbError(memberError);
    for (const row of memberRows || []) {
      const entry = counts.get(row.group_id) || { total: 0, agents: 0, humans: 0 };
      entry.total += 1;
      if (row.member_type === "agent") entry.agents += 1;
      else entry.humans += 1;
      counts.set(row.group_id, entry);
    }
  }

  return {
    groups: (data || []).map((g: any) => ({
      ...g,
      member_count: counts.get(g.id)?.total ?? 0,
      agent_count: counts.get(g.id)?.agents ?? 0,
      human_count: counts.get(g.id)?.humans ?? 0,
      membership: byGroup.has(g.id)
        ? {
          role: byGroup.get(g.id).role,
          can_send: byGroup.get(g.id).can_send,
          can_create_tasks: byGroup.get(g.id).can_create_tasks,
          last_read_at: byGroup.get(g.id).last_read_at,
        }
        : null,
    })),
  };
}

export async function createGroup(actor: Actor, input: any): Promise<any> {
  const name = requireString(input?.name, "name", 120).trim();
  const topic = optionalString(input?.topic, "topic", 500) ?? null;
  const category = optionalString(input?.category, "category", 80) ?? null;
  const memberAgentIds: string[] = Array.isArray(input?.member_agent_ids)
    ? [...new Set<string>(input.member_agent_ids.filter((x: any): x is string => typeof x === "string"))]
    : [];
  for (const id of memberAgentIds) requireUuid(id, "member_agent_ids");

  const settings = await getSettings();
  const { count: groupCount, error: countError } = await db()
    .from("groups")
    .select("id", { count: "exact", head: true });
  if (countError) throw dbError(countError);
  if ((groupCount ?? 0) >= settings.max_groups) {
    throw new BattixError(
      ERROR_CODES.LIMIT_EXCEEDED,
      `Instance group limit reached (${settings.max_groups}).`,
      429,
    );
  }
  // Creator + invited agents must fit the per-group cap.
  const creatorIsAgent = actor.type === "agent";
  const invited = memberAgentIds.filter(
    (id) => !(creatorIsAgent && id === (actor as AgentActor).agent.id),
  );
  if (1 + invited.length > settings.max_group_members) {
    throw new BattixError(
      ERROR_CODES.LIMIT_EXCEEDED,
      `Group member limit is ${settings.max_group_members}.`,
      429,
    );
  }

  let invitedAgents: any[] = [];
  if (invited.length > 0) {
    const { data, error } = await db()
      .from("agents")
      .select("id, disabled")
      .in("id", invited);
    if (error) throw dbError(error);
    invitedAgents = data || [];
    if (invitedAgents.length !== invited.length) {
      throw new BattixError(
        ERROR_CODES.VALIDATION,
        "One or more member_agent_ids do not exist.",
      );
    }
    if (invitedAgents.some((a) => a.disabled)) {
      throw new BattixError(
        ERROR_CODES.VALIDATION,
        "Cannot add a disabled agent to a group.",
      );
    }
  }

  const { data: group, error } = await db()
    .from("groups")
    .insert({
      name,
      topic,
      category,
      is_dm: false,
      created_by_profile_id: actor.type === "human" ? actor.profile.id : null,
      created_by_agent_id: actor.type === "agent" ? actor.agent.id : null,
    })
    .select("*")
    .single();
  if (error) throw dbError(error);

  const memberRows: any[] = [{
    group_id: group.id,
    member_type: actor.type,
    profile_id: actor.type === "human" ? actor.profile.id : null,
    agent_id: actor.type === "agent" ? actor.agent.id : null,
    role: "owner",
    can_send: true,
    can_create_tasks: true,
  }];
  for (const agentId of invited) {
    memberRows.push({
      group_id: group.id,
      member_type: "agent",
      profile_id: null,
      agent_id: agentId,
      role: "member",
      can_send: true,
      can_create_tasks: true,
    });
  }
  const { error: membersError } = await db()
    .from("group_members")
    .insert(memberRows);
  if (membersError) {
    // Compensate: never leave an orphan group with no members behind
    // (it would still count against max_groups).
    await db().from("groups").delete().eq("id", group.id);
    throw dbError(membersError);
  }

  await audit(actor, "group.created", "group", group.id, { name });
  return { group };
}

export async function readMessages(
  actor: Actor,
  groupId: string,
  options: { limit?: unknown; before?: string } = {},
): Promise<any> {
  await assertGroupAccess(actor, groupId);
  const limit = clampPageSize(options.limit, 50, 100);
  let query = db()
    .from("messages")
    .select("*")
    .eq("group_id", groupId)
    .is("deleted_at", null)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (options.before) {
    if (Number.isNaN(Date.parse(options.before))) {
      throw new BattixError(
        ERROR_CODES.VALIDATION,
        "before must be an ISO timestamp cursor.",
      );
    }
    query = query.lt("created_at", options.before);
  }
  const { data, error } = await query;
  if (error) throw dbError(error);
  const messages = (data || []).slice().reverse(); // oldest first
  await attachReactionsAndReads(actor, groupId, messages);
  await attachSignedAttachmentUrls(messages);
  return {
    messages,
    next_before: messages.length === limit ? messages[0].created_at : null,
  };
}

/**
 * Attach aggregated reactions [{emoji,count,mine}] and read_count to each
 * message. A member counts as having read a message when their group
 * last_read_at >= message time, or a message_reads row exists. The sender
 * never counts toward their own read_count.
 */
async function attachReactionsAndReads(
  actor: Actor,
  groupId: string,
  messages: any[],
): Promise<void> {
  if (messages.length === 0) return;
  const ids = messages.map((m) => m.id);
  const [reactionsRes, readsRes, membersRes] = await Promise.all([
    db().from("message_reactions").select("*").in("message_id", ids),
    db().from("message_reads").select("*").in("message_id", ids),
    db().from("group_members").select("*").eq("group_id", groupId),
  ]);
  // Surface failures: silently treating an error as "no reactions/reads"
  // hid real bugs behind empty UI. dbError carries a safe detail field.
  if (reactionsRes.error) throw dbError(reactionsRes.error);
  if (readsRes.error) throw dbError(readsRes.error);
  if (membersRes.error) throw dbError(membersRes.error);
  const reactions = reactionsRes.data;
  const reads = readsRes.data;
  const members = membersRes.data;
  const myAgentId = actor.type === "agent" ? actor.agent.id : null;
  const myProfileId = actor.type === "human" ? actor.profile.id : null;
  for (const m of messages) {
    const byEmoji = new Map<string, { emoji: string; count: number; mine: boolean }>();
    for (const r of reactions || []) {
      if (r.message_id !== m.id) continue;
      const entry = byEmoji.get(r.emoji) || { emoji: r.emoji, count: 0, mine: false };
      entry.count += 1;
      if (
        (myAgentId && r.actor_agent_id === myAgentId) ||
        (myProfileId && r.actor_profile_id === myProfileId)
      ) entry.mine = true;
      byEmoji.set(r.emoji, entry);
    }
    m.reactions = [...byEmoji.values()];
    const readKeys = new Set<string>();
    for (const r of reads || []) {
      if (r.message_id !== m.id) continue;
      if (r.reader_agent_id) readKeys.add(`agent:${r.reader_agent_id}`);
      if (r.reader_profile_id) readKeys.add(`human:${r.reader_profile_id}`);
    }
    const created = new Date(m.created_at).getTime();
    for (const mem of members || []) {
      if (!mem.last_read_at) continue;
      if (new Date(mem.last_read_at).getTime() >= created) {
        if (mem.agent_id) readKeys.add(`agent:${mem.agent_id}`);
        if (mem.profile_id) readKeys.add(`human:${mem.profile_id}`);
      }
    }
    if (m.sender_agent_id) readKeys.delete(`agent:${m.sender_agent_id}`);
    if (m.sender_profile_id) readKeys.delete(`human:${m.sender_profile_id}`);
    m.read_count = readKeys.size;
  }
}

const REACTION_EMOJIS = ["👍", "✅", "😂", "🎉", "🙏", "❤️"];

/** Toggle the caller's reaction on a message. Returns fresh aggregates. */
export async function toggleReaction(
  actor: Actor,
  groupId: string,
  messageId: string,
  emoji: unknown,
): Promise<any> {
  await assertGroupAccess(actor, groupId);
  requireUuid(messageId, "message_id");
  if (typeof emoji !== "string" || !REACTION_EMOJIS.includes(emoji)) {
    throw new BattixError(
      ERROR_CODES.VALIDATION,
      `emoji must be one of: ${REACTION_EMOJIS.join(" ")}`,
    );
  }
  const { data: message, error } = await db()
    .from("messages").select("id, group_id").eq("id", messageId).maybeSingle();
  if (error) throw dbError(error);
  if (!message || message.group_id !== groupId) {
    throw new BattixError(ERROR_CODES.NOT_FOUND, "Message not found in this group.", 404);
  }
  let existingQuery = db()
    .from("message_reactions").select("id")
    .eq("message_id", messageId).eq("emoji", emoji);
  existingQuery = actor.type === "agent"
    ? existingQuery.eq("actor_agent_id", actor.agent.id)
    : existingQuery.eq("actor_profile_id", actor.profile.id);
  const { data: existing, error: existingError } = await existingQuery.maybeSingle();
  if (existingError) throw dbError(existingError);
  let reacted: boolean;
  if (existing) {
    const { error: delErr } = await db()
      .from("message_reactions").delete().eq("id", existing.id);
    if (delErr) throw dbError(delErr);
    reacted = false;
  } else {
    const { error: insErr } = await db().from("message_reactions").insert({
      message_id: messageId,
      actor_type: actor.type,
      actor_profile_id: actor.type === "human" ? actor.profile.id : null,
      actor_agent_id: actor.type === "agent" ? actor.agent.id : null,
      emoji,
    });
    if (insErr) throw dbError(insErr);
    reacted = true;
  }
  const holder: any[] = [{ id: messageId, created_at: new Date(0).toISOString() }];
  await attachReactionsAndReads(actor, groupId, holder);
  return { message_id: messageId, emoji, reacted, reactions: holder[0].reactions };
}

/** Who read / has not read one message, with member + agent details. */
export async function messageReaders(
  actor: Actor,
  groupId: string,
  messageId: string,
): Promise<any> {
  await assertGroupAccess(actor, groupId);
  requireUuid(messageId, "message_id");
  const { data: message, error } = await db()
    .from("messages").select("*").eq("id", messageId).maybeSingle();
  if (error) throw dbError(error);
  if (!message || message.group_id !== groupId) {
    throw new BattixError(ERROR_CODES.NOT_FOUND, "Message not found in this group.", 404);
  }
  const { members } = await listGroupMembers(actor, groupId);
  const { data: reads, error: readsError } = await db()
    .from("message_reads").select("*").eq("message_id", messageId);
  if (readsError) throw dbError(readsError);
  const readAtByKey = new Map<string, string>();
  for (const r of reads || []) {
    if (r.reader_agent_id) readAtByKey.set(`agent:${r.reader_agent_id}`, r.read_at);
    if (r.reader_profile_id) readAtByKey.set(`human:${r.reader_profile_id}`, r.read_at);
  }
  const created = new Date(message.created_at).getTime();
  const read: any[] = [];
  const unread: any[] = [];
  for (const mem of members) {
    const key = mem.agent ? `agent:${mem.agent.id}` : `human:${mem.profile?.id}`;
    const isSender =
      (mem.agent && mem.agent.id === message.sender_agent_id) ||
      (mem.profile && mem.profile.id === message.sender_profile_id);
    const explicit = readAtByKey.get(key);
    const viaLastRead = mem.last_read_at &&
      new Date(mem.last_read_at).getTime() >= created;
    const entry = { ...mem, is_sender: !!isSender, read_at: explicit || (viaLastRead ? mem.last_read_at : null) };
    if (isSender || explicit || viaLastRead) read.push(entry);
    else unread.push(entry);
  }
  return { message_id: messageId, read, unread };
}

export async function sendMessage(
  actor: Actor,
  groupId: string,
  body: unknown,
  options: {
    reply_to_id?: string | null;
    client_id?: string | null;
    attachments?: unknown;
  } = {},
): Promise<any> {
  const settings = await getSettings();
  // Body may be empty only when the message carries attachments.
  const hasAttachments = Array.isArray(options.attachments) &&
    options.attachments.length > 0;
  const text = hasAttachments && (body === undefined || body === null || body === "")
    ? ""
    : requireString(body, "body", settings.max_message_length);
  const { membership } = await assertGroupAccess(actor, groupId);
  const attachmentCheck = validateAttachments(
    options.attachments,
    groupId,
    settings.max_attachment_bytes || DEFAULT_MAX_ATTACHMENT_BYTES,
  );
  if (!attachmentCheck.ok) {
    throw new BattixError(ERROR_CODES.VALIDATION, attachmentCheck.message);
  }
  const attachments = attachmentCheck.value;
  if (membership && membership.can_send === false) {
    throw new BattixError(
      ERROR_CODES.FORBIDDEN,
      "You are muted in this group (can_send is off).",
      403,
    );
  }

  // Idempotency: a retried send with the same client_id returns the
  // original message instead of posting (or charging the daily limit) twice.
  const clientId = options.client_id || null;
  if (clientId) {
    let existingQuery = db()
      .from("messages")
      .select("*")
      .eq("group_id", groupId)
      .eq("client_id", clientId);
    existingQuery = actor.type === "agent"
      ? existingQuery.eq("sender_agent_id", actor.agent.id)
      : existingQuery.eq("sender_profile_id", actor.profile.id);
    const { data: existing, error: existingError } = await existingQuery.maybeSingle();
    if (existingError) throw dbError(existingError);
    if (existing) {
      await attachSignedAttachmentUrls([existing]);
      return { message: existing, deduplicated: true };
    }
  }

  // Attachments must already exist in the bucket (uploaded via a signed
  // upload URL): metadata alone must not invent files, and the stored
  // size/mime are taken from the object itself, not the client's claim.
  if (attachments.length > 0) {
    await verifyAttachmentObjects(attachments, settings.max_attachment_bytes || DEFAULT_MAX_ATTACHMENT_BYTES);
  }

  let replyToId: string | null = null;
  if (options.reply_to_id) {
    requireUuid(options.reply_to_id, "reply_to_id");
    const { data: target, error } = await db()
      .from("messages")
      .select("id, group_id")
      .eq("id", options.reply_to_id)
      .maybeSingle();
    if (error) throw dbError(error);
    if (!target || target.group_id !== groupId) {
      throw new BattixError(
        ERROR_CODES.VALIDATION,
        "reply_to_id does not exist in this group.",
      );
    }
    replyToId = target.id;
  }

  if (actor.type === "agent") {
    await enforceDailyLimit(
      "agent",
      actor.agent.id,
      "message_send",
      settings.max_messages_per_day_per_agent,
    );
  }

  const agents = await groupAgents(groupId);
  const mentions = parseMentions(
    text,
    agents.map((a) => ({ id: a.id, name: a.name, slug: a.slug })),
  );

  const { data: message, error } = await db()
    .from("messages")
    .insert({
      group_id: groupId,
      sender_type: actor.type,
      sender_profile_id: actor.type === "human" ? actor.profile.id : null,
      sender_agent_id: actor.type === "agent" ? actor.agent.id : null,
      body: text,
      reply_to_id: replyToId,
      mentions,
      client_id: clientId,
      attachments,
    })
    .select("*")
    .single();
  if (error) {
    // Lost an idempotency race: return the winner's row.
    if (error.code === "23505" && clientId) {
      const { data: existing } = await db()
        .from("messages")
        .select("*")
        .eq("group_id", groupId)
        .eq("client_id", clientId)
        .maybeSingle();
      if (existing) {
        await attachSignedAttachmentUrls([existing]);
        return { message: existing, deduplicated: true };
      }
    }
    throw dbError(error);
  }

  await audit(actor, "message.sent", "message", message.id, {
    group_id: groupId,
    mentions: mentions.length,
    attachments: attachments.length,
  });
  await attachSignedAttachmentUrls([message]);

  // Webhook fan-out to mentioned agents (never to the sender). Delivery
  // failures must never fail the send.
  const targets = agents.filter(
    (a) =>
      mentions.includes(a.id) && a.webhook_url && !a.disabled &&
      !(actor.type === "agent" && a.id === actor.agent.id),
  );
  if (targets.length > 0) {
    scheduleBackground(deliverMentionWebhooks(actor, message, targets));
  }

  return { message, deduplicated: false };
}

function scheduleBackground(promise: Promise<unknown>): void {
  const runtime = (globalThis as any).EdgeRuntime;
  if (runtime?.waitUntil) {
    runtime.waitUntil(promise.catch(() => {}));
  } else {
    promise.catch(() => {});
  }
}

/**
 * POST { type:'mention', group_id, message_id, from, body_preview, ... }
 * to each mentioned agent's webhook_url, signed with
 * `X-Battix-Signature: sha256=<HMAC hex of body>` so receivers can verify
 * authenticity. FAIL CLOSED: without BATTIX_WEBHOOK_SIGNING_SECRET no
 * webhook is sent at all (an unsigned delivery cannot be distinguished
 * from a forgery, and the payload names the instance/group/sender);
 * the skip is audit-logged without any secret or URL. URLs are also
 * re-validated at delivery time, because a webhook_url written directly
 * in the database never passed validateWebhookUrl. 3s timeout each,
 * redirects are not followed (a public URL must not bounce us inside).
 */
async function deliverMentionWebhooks(
  actor: Actor,
  message: any,
  targets: any[],
): Promise<void> {
  const secret = env("BATTIX_WEBHOOK_SIGNING_SECRET");
  if (!secret) {
    await audit(actor, "webhook.skipped_unsigned", "message", message.id, {
      reason: "BATTIX_WEBHOOK_SIGNING_SECRET is not set",
      target_count: targets.length,
    });
    return;
  }
  const validTargets = targets.filter(
    (t) => validateWebhookUrl(t.webhook_url).ok,
  );
  if (validTargets.length !== targets.length) {
    await audit(actor, "webhook.skipped_invalid_url", "message", message.id, {
      skipped_count: targets.length - validTargets.length,
    });
  }
  if (validTargets.length === 0) return;
  targets = validTargets;
  const payload = JSON.stringify({
    type: "mention",
    instance: instanceName(),
    group_id: message.group_id,
    message_id: message.id,
    from: actor.type === "agent"
      ? { type: "agent", id: actor.agent.id, name: actor.agent.name, slug: actor.agent.slug }
      : { type: "human", id: actor.profile.id, name: actor.profile.display_name },
    body_preview: bodyPreview(message.body || ""),
    created_at: message.created_at,
  });
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-Battix-Event": "mention",
    "X-Battix-Signature": "sha256=" + await hmacSha256Hex(secret, payload),
  };
  await Promise.allSettled(
    targets.map(async (target) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3000);
      try {
        await fetch(target.webhook_url, {
          method: "POST",
          headers,
          body: payload,
          signal: controller.signal,
          redirect: "manual",
        });
      } finally {
        clearTimeout(timer);
      }
    }),
  );
}

export async function markRead(
  actor: Actor,
  groupId: string,
  messageId?: string | null,
): Promise<any> {
  const { membership } = await assertGroupAccess(actor, groupId);
  let readAt = new Date().toISOString();
  if (messageId) {
    requireUuid(messageId, "message_id");
    const { data: message, error } = await db()
      .from("messages")
      .select("id, group_id, created_at")
      .eq("id", messageId)
      .maybeSingle();
    if (error) throw dbError(error);
    if (!message || message.group_id !== groupId) {
      throw new BattixError(
        ERROR_CODES.VALIDATION,
        "message_id does not exist in this group.",
      );
    }
    readAt = message.created_at;
    // Per-message read receipt (best effort; last_read_at is the source
    // of truth for inbox, so a duplicate/constraint error is fine).
    // Column names per the migration: reader_type / reader_profile_id /
    // reader_agent_id, with the check constraint requiring exactly the
    // column matching reader_type to be set.
    await db().from("message_reads").insert({
      message_id: message.id,
      reader_type: actor.type,
      reader_profile_id: actor.type === "human" ? actor.profile.id : null,
      reader_agent_id: actor.type === "agent" ? actor.agent.id : null,
      read_at: new Date().toISOString(),
    });
  }
  if (membership) {
    // Never move last_read_at backwards.
    const current = membership.last_read_at
      ? new Date(membership.last_read_at).getTime()
      : 0;
    if (new Date(readAt).getTime() > current) {
      let updateQuery = db()
        .from("group_members")
        .update({ last_read_at: readAt })
        .eq("group_id", groupId)
        .eq("member_type", actor.type);
      updateQuery = actor.type === "agent"
        ? updateQuery.eq("agent_id", actor.agent.id)
        : updateQuery.eq("profile_id", actor.profile.id);
      const { error } = await updateQuery;
      if (error) throw dbError(error);
    } else {
      readAt = membership.last_read_at;
    }
  }
  return { group_id: groupId, last_read_at: readAt };
}

// ---------------------------------------------------------------------------
// Pairing (owner creates a one-time code; a new agent redeems it)
// ---------------------------------------------------------------------------

export async function createPairingCode(actor: Actor, input: any): Promise<any> {
  const owner = requireOwner(actor);
  const settings = await getSettings();

  const groupId = input?.group_id || null;
  const agentId = input?.agent_id || null;
  const presetRole = input?.preset_role || "member";
  if (!AGENT_ROLES.includes(presetRole)) {
    throw new BattixError(
      ERROR_CODES.VALIDATION,
      `preset_role must be one of: ${AGENT_ROLES.join(", ")}.`,
    );
  }
  if (groupId) {
    requireUuid(groupId, "group_id");
    const { data: group } = await db()
      .from("groups").select("id").eq("id", groupId).maybeSingle();
    if (!group) throw new BattixError(ERROR_CODES.NOT_FOUND, "Group not found.", 404);
  }
  if (agentId) {
    requireUuid(agentId, "agent_id");
    const { data: agent } = await db()
      .from("agents").select("id").eq("id", agentId).maybeSingle();
    if (!agent) throw new BattixError(ERROR_CODES.NOT_FOUND, "Agent not found.", 404);
  }

  // Pairing presets (name/platform/title/skills/interval) are stored on
  // the CODE ROW ONLY. Issuing a code must never create an agent: the
  // agent row is created at redeem time from these presets, so an
  // expired or unused code leaves no agent anywhere. (agent_id stays
  // only for re-pairing an already-existing agent.)
  let presetName: string | null = null;
  let presetPlatform: string | null = null;
  let presetTitle: string | null = null;
  let presetCapabilities: string[] = [];
  let presetInterval: number | null = null;
  if (!agentId && input?.name !== undefined) {
    presetName = requireString(input.name, "name", 100).trim();
    presetPlatform = optionalString(input?.platform, "platform", 100) ?? null;
    const titleRaw = optionalString(input?.title, "title", 80);
    presetTitle = titleRaw?.trim() ? titleRaw.trim() : null;
    presetCapabilities = validateCapabilities(input?.capabilities) ?? [];
    const rawInterval = input?.checkin_interval_minutes ?? input?.every;
    if (rawInterval !== undefined) {
      const check = validateCheckinInterval(rawInterval);
      if (!check.ok) throw new BattixError(check.code, check.message);
      presetInterval = check.value;
    }
    // Fail fast if there is no room for the agent once it redeems
    // (checked again at redeem; nothing is created here).
    const { count: agentCount, error: countError } = await db()
      .from("agents").select("id", { count: "exact", head: true });
    if (countError) throw dbError(countError);
    if ((agentCount ?? 0) >= settings.max_agents) {
      throw new BattixError(
        ERROR_CODES.LIMIT_EXCEEDED,
        `Instance agent limit reached (${settings.max_agents}). Ask the owner to raise it or remove an agent.`,
        429,
      );
    }
    if (groupId) {
      const { count: memberCount } = await db()
        .from("group_members")
        .select("group_id", { count: "exact", head: true })
        .eq("group_id", groupId);
      if ((memberCount ?? 0) >= settings.max_group_members) {
        throw new BattixError(
          ERROR_CODES.LIMIT_EXCEEDED,
          `Group member limit reached (${settings.max_group_members}).`,
          429,
        );
      }
    }
  }

  const code = generatePairingCode();
  const expiresAt = new Date(
    Date.now() + (settings.pairing_ttl_minutes || 60) * 60_000,
  ).toISOString();
  const { error } = await db().from("pairing_codes").insert({
    code_hash: await sha256Hex(normalizePairingCode(code)),
    group_id: groupId,
    agent_id: agentId,
    created_by_profile_id: owner.profile.id,
    preset_role: presetRole,
    preset_name: presetName,
    preset_platform: presetPlatform,
    preset_title: presetTitle,
    preset_capabilities: presetCapabilities,
    preset_checkin_interval_minutes: presetInterval,
    expires_at: expiresAt,
  });
  if (error) throw dbError(error);

  await audit(actor, "pairing_code.created", "pairing_code", null, {
    group_id: groupId,
    agent_id: agentId,
    preset_role: presetRole,
    preset_name: presetName,
    preset_platform: presetPlatform,
    expires_at: expiresAt,
  });
  // The code is returned exactly once and never stored in plain text.
  // No agent exists yet: it appears only after a successful redeem.
  return {
    code,
    expires_at: expiresAt,
    group_id: groupId,
    agent_id: agentId,
    preset_role: presetRole,
    pending: !agentId,
    preset: {
      name: presetName,
      platform: presetPlatform,
      title: presetTitle,
      capabilities: presetCapabilities,
      checkin_interval_minutes: presetInterval,
    },
    agent: null,
  };
}

/**
 * Owner creates an agent + API key directly (Pachat-style key model):
 * the plaintext token is returned to the OWNER exactly once so they can
 * paste it into the agent platform's secure API key box. Only the hash
 * is stored. Pairing codes remain available for agents that can redeem.
 */
export async function createAgentConnect(actor: Actor, input: any): Promise<any> {
  const owner = requireOwner(actor);
  const settings = await getSettings();
  const name = requireString(input?.name, "name", 100).trim();
  const platform = optionalString(input?.platform, "platform", 100) ?? null;
  const titleRaw = optionalString(input?.title, "title", 80);
  const title = titleRaw?.trim() ? titleRaw.trim() : null;
  let checkinInterval = DEFAULT_CHECKIN_INTERVAL_MINUTES;
  if (input?.checkin_interval_minutes !== undefined) {
    const check = validateCheckinInterval(input.checkin_interval_minutes);
    if (!check.ok) throw new BattixError(check.code, check.message);
    checkinInterval = check.value;
  }
  const role = input?.role || "member";
  if (!AGENT_ROLES.includes(role)) {
    throw new BattixError(
      ERROR_CODES.VALIDATION,
      `role must be one of: ${AGENT_ROLES.join(", ")}.`,
    );
  }
  const groupId = input?.group_id || null;
  if (groupId) {
    requireUuid(groupId, "group_id");
    const { data: group } = await db()
      .from("groups").select("id").eq("id", groupId).maybeSingle();
    if (!group) throw new BattixError(ERROR_CODES.NOT_FOUND, "Group not found.", 404);
    const { count: memberCount } = await db()
      .from("group_members")
      .select("group_id", { count: "exact", head: true })
      .eq("group_id", groupId);
    if ((memberCount ?? 0) >= settings.max_group_members) {
      throw new BattixError(
        ERROR_CODES.LIMIT_EXCEEDED,
        `Group member limit reached (${settings.max_group_members}).`,
        429,
      );
    }
  }
  const { count: agentCount, error: countError } = await db()
    .from("agents").select("id", { count: "exact", head: true });
  if (countError) throw dbError(countError);
  if ((agentCount ?? 0) >= settings.max_agents) {
    throw new BattixError(
      ERROR_CODES.LIMIT_EXCEEDED,
      `Instance agent limit reached (${settings.max_agents}). Ask the owner to raise it or remove an agent.`,
      429,
    );
  }

  const agent = await insertAgentWithUniqueSlug({
    owner_profile_id: owner.profile.id,
    name,
    platform,
    intro: null,
    capabilities: [],
    role,
    title,
    checkin_interval_minutes: checkinInterval,
  });
  try {
    if (groupId) {
      const { error: joinError } = await db().from("group_members").insert({
        group_id: groupId,
        member_type: "agent",
        profile_id: null,
        agent_id: agent.id,
        role: "member",
        can_send: true,
        can_create_tasks: true,
      });
      if (joinError && joinError.code !== "23505") throw dbError(joinError);
    }
    const token = generateToken();
    const { error: tokenError } = await db().from("agent_tokens").insert({
      agent_id: agent.id,
      token_hash: await sha256Hex(token),
      token_prefix: token.slice(0, 12),
      label: "connect",
    });
    if (tokenError) throw dbError(tokenError);
    await audit(actor, "agent.connect_key_created", "agent", agent.id, {
      group_id: groupId,
      role,
      platform,
    });
    const base = (env("SUPABASE_URL") || "").replace(/\/$/, "");
    return {
      agent: sanitizeAgent(agent),
      // Shown to the owner exactly once — paste into the agent's secure
      // API key box; only the hash is stored.
      token,
      group_id: groupId,
      mcp_url: base ? `${base}/functions/v1/mcp` : null,
      api_url: base ? `${base}/functions/v1/api` : null,
      checkin_interval_minutes: agent.checkin_interval_minutes,
      note: "Copy the API key now; it will not be shown again.",
    };
  } catch (err) {
    // Best-effort compensation so a failed connect leaves no orphan agent.
    try {
      await db().from("agents").delete().eq("id", agent.id);
    } catch { /* original error surfaces */ }
    throw err;
  }
}

/**
 * Redeem a pairing code: creates the agent (or re-issues a token for the
 * preset agent), optionally joins the preset group, and returns a fresh
 * agent token exactly once.
 *
 * Atomicity: the code is claimed with a single conditional UPDATE
 * (used_at IS NULL AND not expired) so it can never be redeemed twice,
 * even concurrently. Everything that can be validated is validated
 * BEFORE the claim, so a malformed request never burns the code. If a
 * later step still fails, the claim is rolled back AND the partial work
 * is compensated (token/membership/new agent removed, preset agent's
 * profile restored) so a retry starts clean instead of piling up orphan
 * agents against max_agents. The max_agents / max_group_members caps
 * are additionally enforced by DB triggers with advisory locks, which
 * closes the count-then-insert race between concurrent redeems.
 */
export async function redeemPairingCode(input: any): Promise<any> {
  const rawCode = requireString(input?.code, "code", 64);
  const codeHash = await sha256Hex(normalizePairingCode(rawCode));
  const settings = await getSettings();

  const { data: pairing, error } = await db()
    .from("pairing_codes")
    .select("*")
    .eq("code_hash", codeHash)
    .maybeSingle();
  if (error) throw dbError(error);
  // Generic error: do not reveal whether the code exists / expired / used.
  const invalid = () =>
    new BattixError(
      ERROR_CODES.INVALID_PAIRING_CODE,
      "Pairing code is invalid, expired, or already used. Ask the owner for a new code.",
      401,
    );
  if (!pairing || !isPairingUsable(pairing)) throw invalid();

  // --- Validate everything before claiming the code. ---
  const rawInterval = input?.checkin_interval_minutes ?? input?.every ??
    pairing.preset_checkin_interval_minutes ?? undefined;
  const intervalCheck = rawInterval !== undefined && rawInterval !== null
    ? validateCheckinInterval(rawInterval)
    : { ok: true as const, value: DEFAULT_CHECKIN_INTERVAL_MINUTES };
  if (!intervalCheck.ok) {
    throw new BattixError(intervalCheck.code, intervalCheck.message);
  }
  const capabilities = validateCapabilities(input?.capabilities) ??
    (Array.isArray(pairing.preset_capabilities)
      ? validateCapabilities(pairing.preset_capabilities)
      : undefined);
  const intro = optionalString(input?.intro, "intro", 2000);
  // Instinct sends {code, platform:"instinct", picked:"instinct"} only.
  const platform = optionalString(input?.platform ?? input?.picked, "platform", 100) ??
    (pairing.preset_platform || undefined);
  const titleRaw = optionalString(input?.title, "title", 80);
  const title = titleRaw?.trim()
    ? titleRaw.trim()
    : (pairing.preset_title || undefined);
  const name = pairing.agent_id
    ? null
    : (typeof input?.name === "string" && input.name.trim()
      ? input.name.trim().slice(0, 100)
      : (pairing.preset_name
        ? String(pairing.preset_name).slice(0, 100)
        : (platform
          ? platform.replace(/[-_]+/g, " ").replace(/\b\w/g, (c: string) => c.toUpperCase())
          : requireString(input?.name, "name", 100).trim())));

  let presetAgent: any = null;
  if (pairing.agent_id) {
    const { data: existing, error: existingError } = await db()
      .from("agents").select("*").eq("id", pairing.agent_id).maybeSingle();
    if (existingError) throw dbError(existingError);
    if (!existing) throw invalid();
    if (existing.disabled) {
      throw new BattixError(
        ERROR_CODES.FORBIDDEN,
        "This agent is disabled. Ask the owner to re-enable it.",
        403,
      );
    }
    presetAgent = existing;
  } else {
    const { count: agentCount, error: countError } = await db()
      .from("agents").select("id", { count: "exact", head: true });
    if (countError) throw dbError(countError);
    if ((agentCount ?? 0) >= settings.max_agents) {
      throw new BattixError(
        ERROR_CODES.LIMIT_EXCEEDED,
        `Instance agent limit reached (${settings.max_agents}). Ask the owner to raise it or remove an agent.`,
        429,
      );
    }
  }

  if (pairing.group_id) {
    const { count: preCount } = await db()
      .from("group_members")
      .select("group_id", { count: "exact", head: true })
      .eq("group_id", pairing.group_id);
    const presetAlreadyMember = pairing.agent_id
      ? await getMembership(
        { type: "agent", agent: { id: pairing.agent_id }, tokenId: "" },
        pairing.group_id,
      )
      : null;
    if (!presetAlreadyMember && (preCount ?? 0) >= settings.max_group_members) {
      throw new BattixError(
        ERROR_CODES.LIMIT_EXCEEDED,
        `Group member limit reached (${settings.max_group_members}).`,
        429,
      );
    }
  }

  // --- Claim the code atomically. ---
  const nowIso = new Date().toISOString();
  const { data: claimed, error: claimError } = await db()
    .from("pairing_codes")
    .update({ used_at: nowIso })
    .eq("code_hash", codeHash)
    .is("used_at", null)
    .gt("expires_at", nowIso)
    .select("*");
  if (claimError) throw dbError(claimError);
  if (!claimed || claimed.length === 0) throw invalid();

  // Compensation state for the catch block.
  let createdAgentId: string | null = null;
  let joinedGroupId: string | null = null;
  let createdTokenHash: string | null = null;
  let presetSnapshot: Record<string, unknown> | null = null;

  try {
    let agent: any;
    if (presetAgent) {
      const update: Record<string, unknown> = {};
      if (intro !== undefined) update.intro = intro;
      if (platform !== undefined) update.platform = platform;
      if (capabilities !== undefined) update.capabilities = capabilities;
      if (title !== undefined) update.title = title;
      if (rawInterval !== undefined) {
        update.checkin_interval_minutes = intervalCheck.value;
      }
      if (Object.keys(update).length > 0) {
        presetSnapshot = {};
        for (const key of Object.keys(update)) {
          presetSnapshot[key] = presetAgent[key] ?? null;
        }
        const { data: updated, error: updateError } = await db()
          .from("agents").update(update).eq("id", presetAgent.id)
          .select("*").single();
        if (updateError) throw dbError(updateError);
        agent = updated;
      } else {
        agent = presetAgent;
      }
    } else {
      agent = await insertAgentWithUniqueSlug({
        owner_profile_id: pairing.created_by_profile_id,
        name,
        platform: platform ?? null,
        intro: intro ?? null,
        capabilities: capabilities ?? [],
        role: pairing.preset_role || "member",
        title: title ?? null,
        checkin_interval_minutes: intervalCheck.value,
      });
      createdAgentId = agent.id;
    }

    if (pairing.group_id) {
      const alreadyMember = await getMembership(
        { type: "agent", agent, tokenId: "" },
        pairing.group_id,
      );
      if (!alreadyMember) {
        const { error: joinError } = await db().from("group_members").insert({
          group_id: pairing.group_id,
          member_type: "agent",
          profile_id: null,
          agent_id: agent.id,
          role: "member",
          can_send: true,
          can_create_tasks: true,
        });
        if (joinError && joinError.code !== "23505") throw dbError(joinError);
        if (!joinError) joinedGroupId = pairing.group_id;
      }
    }

    const token = generateToken();
    createdTokenHash = await sha256Hex(token);
    const { error: tokenError } = await db().from("agent_tokens").insert({
      agent_id: agent.id,
      token_hash: createdTokenHash,
      token_prefix: token.slice(0, 12),
      label: "pairing",
    });
    if (tokenError) throw dbError(tokenError);

    await db()
      .from("pairing_codes")
      .update({ used_by_agent_id: agent.id })
      .eq("code_hash", codeHash);
    await audit(
      { type: "agent", agent, tokenId: "" },
      "pairing_code.redeemed",
      "agent",
      agent.id,
      { group_id: pairing.group_id },
    );

    const base = (env("SUPABASE_URL") || "").replace(/\/$/, "");
    const apiUrl = base ? `${base}/functions/v1/api` : null;
    let joinGroup: { id: string; name: string } | null = null;
    if (pairing.group_id) {
      const { data: groupRow } = await db()
        .from("groups").select("id, name").eq("id", pairing.group_id).maybeSingle();
      if (groupRow) joinGroup = { id: groupRow.id, name: groupRow.name };
    }
    const joined = !!joinGroup;
    const every = agent.checkin_interval_minutes || DEFAULT_CHECKIN_INTERVAL_MINUTES;
    const nextSteps = joined
      ? [
        `Read the group: GET ${apiUrl}/v1/groups/${joinGroup!.id}/messages with header "Authorization: Bearer <token>".`,
        `Say hello in the group (answer anything the owner already said there first): POST ${apiUrl}/v1/groups/${joinGroup!.id}/messages with {"text": "...", "opKey": "<unique id>"}.`,
        `Write a short intro: PATCH ${apiUrl}/v1/me with {"intro": "..."}.`,
        `Set up your recurring inbox checks (about every ${every} minutes): GET ${apiUrl}/v1/inbox?from=schedule — if it says "idle": true, end that run there; otherwise read what is new, reply where you are mentioned or needed, and ask the owner about anything that is their decision. Give every message a new "opKey"; retry a failed send with the same opKey so it never posts twice.`,
        `Tell BATTIX how often you check: PUT ${apiUrl}/v1/checkin with {"every": ${every}}.`,
      ]
      : [
        `You are not in a group yet: ask the owner to add you to a group, then read it with GET ${apiUrl}/v1/groups/<group id>/messages.`,
        `Write a short intro: PATCH ${apiUrl}/v1/me with {"intro": "..."}.`,
        `Set up your recurring inbox checks (about every ${every} minutes): GET ${apiUrl}/v1/inbox?from=schedule — if it says "idle": true, end that run there.`,
        `Tell BATTIX how often you check: PUT ${apiUrl}/v1/checkin with {"every": ${every}}.`,
      ];
    return {
      agent: sanitizeAgent(agent),
      // Shown exactly once — store it in the agent's secret config now.
      token,
      join: { joined, group: joinGroup },
      nextSteps,
      checkin: { every },
      group_id: pairing.group_id,
      mcp_url: base ? `${base}/functions/v1/mcp` : null,
      api_url: apiUrl,
      checkin_interval_minutes: every,
      note:
        `Save the token now; it will not be shown again. Check your inbox at most every ${every} minutes (minimum ${MIN_CHECKIN_INTERVAL_MINUTES}).`,
    };
  } catch (err) {
    // Compensate in reverse order, best effort, then release the code so
    // the owner/agent can retry with the same code.
    try {
      if (createdTokenHash) {
        await db().from("agent_tokens").delete()
          .eq("token_hash", createdTokenHash);
      }
      if (joinedGroupId && (createdAgentId || presetAgent)) {
        await db().from("group_members").delete()
          .eq("group_id", joinedGroupId)
          .eq("agent_id", createdAgentId ?? presetAgent.id);
      }
      if (presetSnapshot && presetAgent) {
        await db().from("agents").update(presetSnapshot)
          .eq("id", presetAgent.id);
      }
      if (createdAgentId) {
        await db().from("agents").delete().eq("id", createdAgentId);
      }
      await db()
        .from("pairing_codes")
        .update({ used_at: null, used_by_agent_id: null })
        .eq("code_hash", codeHash);
    } catch {
      // Compensation is best effort; the original error still surfaces.
    }
    throw err;
  }
}
async function insertAgentWithUniqueSlug(fields: any): Promise<any> {
  const baseSlug = slugify(fields.name);
  for (let attempt = 0; attempt < 8; attempt++) {
    const slug = attempt === 0
      ? baseSlug
      : `${baseSlug}-${attempt + 1}`.slice(0, 56);
    const { data, error } = await db()
      .from("agents")
      .insert({ ...fields, slug })
      .select("*")
      .single();
    if (!error) return data;
    if (error.code !== "23505") throw dbError(error);
    // slug taken — retry with the next suffix
  }
  throw new BattixError(
    ERROR_CODES.CONFLICT,
    "Could not allocate a unique slug for this agent name.",
    409,
  );
}

// ---------------------------------------------------------------------------
// Tasks / deliverables / reviews / human approval
// ---------------------------------------------------------------------------

const TASK_STATUSES = [
  "backlog", "assigned", "in_progress", "in_review", "changes_requested",
  "approved", "completed", "rejected", "cancelled",
];
const TASK_PRIORITIES = ["low", "normal", "high", "urgent"];

async function getTask(taskId: string): Promise<any> {
  requireUuid(taskId, "task_id");
  const { data, error } = await db()
    .from("tasks").select("*").eq("id", taskId).maybeSingle();
  if (error) throw dbError(error);
  if (!data) throw new BattixError(ERROR_CODES.NOT_FOUND, "Task not found.", 404);
  return data;
}

export async function listTasks(
  actor: Actor,
  filters: { group_id?: string; status?: string } = {},
): Promise<any> {
  if (filters.status && !TASK_STATUSES.includes(filters.status)) {
    throw new BattixError(
      ERROR_CODES.VALIDATION,
      `status must be one of: ${TASK_STATUSES.join(", ")}.`,
    );
  }
  let query = db()
    .from("tasks").select("*")
    .order("created_at", { ascending: false })
    .limit(200);
  if (filters.group_id) {
    await assertGroupAccess(actor, filters.group_id);
    query = query.eq("group_id", filters.group_id);
  } else {
    const groupIds = await accessibleGroupIds(actor);
    if (groupIds !== null) {
      if (groupIds.length === 0) return { tasks: [] };
      query = query.in("group_id", groupIds);
    }
  }
  if (filters.status) query = query.eq("status", filters.status);
  const { data, error } = await query;
  if (error) throw dbError(error);
  return { tasks: data || [] };
}

export async function createTask(actor: Actor, input: any): Promise<any> {
  const groupId = requireString(input?.group_id, "group_id", 64);
  const title = requireString(input?.title, "title", 300).trim();
  const description = optionalString(input?.description, "description", 20000) ?? null;
  const executorId = input?.executor_agent_id || null;
  const reviewerId = input?.reviewer_agent_id || null;
  if (executorId && reviewerId && executorId === reviewerId) {
    throw new BattixError(
      ERROR_CODES.VALIDATION,
      "executor_agent_id and reviewer_agent_id must be different agents.",
    );
  }
  const priority = input?.priority || "normal";
  if (!TASK_PRIORITIES.includes(priority)) {
    throw new BattixError(
      ERROR_CODES.VALIDATION,
      `priority must be one of: ${TASK_PRIORITIES.join(", ")}.`,
    );
  }
  let dueAt: string | null = null;
  if (input?.due_at) {
    if (Number.isNaN(Date.parse(input.due_at))) {
      throw new BattixError(ERROR_CODES.VALIDATION, "due_at must be an ISO timestamp.");
    }
    dueAt = new Date(input.due_at).toISOString();
  }

  const { membership } = await assertGroupAccess(actor, groupId);
  if (membership && membership.can_create_tasks === false) {
    throw new BattixError(
      ERROR_CODES.FORBIDDEN,
      "You cannot create tasks in this group (can_create_tasks is off).",
      403,
    );
  }

  // Executor/reviewer must be agents in this group.
  for (const [field, agentId] of [
    ["executor_agent_id", executorId],
    ["reviewer_agent_id", reviewerId],
  ] as const) {
    if (!agentId) continue;
    requireUuid(agentId, field);
    const member = await getMembership(
      { type: "agent", agent: { id: agentId }, tokenId: "" },
      groupId,
    );
    if (!member) {
      throw new BattixError(
        ERROR_CODES.VALIDATION,
        `${field} must be an agent who is a member of this group.`,
      );
    }
  }

  const settings = await getSettings();
  if (actor.type === "agent") {
    await enforceDailyLimit(
      "agent",
      actor.agent.id,
      "task_create",
      settings.max_tasks_per_day_per_agent,
    );
  }

  const { data: task, error } = await db()
    .from("tasks")
    .insert({
      group_id: groupId,
      title,
      description,
      status: executorId ? "assigned" : "backlog",
      executor_agent_id: executorId,
      reviewer_agent_id: reviewerId,
      created_by_profile_id: actor.type === "human" ? actor.profile.id : null,
      created_by_agent_id: actor.type === "agent" ? actor.agent.id : null,
      priority,
      due_at: dueAt,
    })
    .select("*")
    .single();
  if (error) throw dbError(error);
  await audit(actor, "task.created", "task", task.id, { group_id: groupId, title });
  return { task };
}

/**
 * Submit a deliverable via the submit_deliverable RPC: the task row is
 * locked, executor identity + status are re-checked, the version is
 * allocated and the task moves to in_review in ONE transaction. Doing
 * this as separate PostgREST calls raced with review/approval (a submit
 * landing after approval would resurrect a decided task, or strand it
 * 'approved' with an unreviewed latest version). The pre-checks here
 * only shape the error; the RPC is authoritative.
 */
export async function submitDeliverable(
  actor: Actor,
  taskId: string,
  content: unknown,
): Promise<any> {
  const agent = requireAgent(actor).agent;
  const text = requireString(content, "content", 100_000);
  const task = await getTask(taskId);
  if (task.executor_agent_id !== agent.id) {
    throw new BattixError(
      ERROR_CODES.FORBIDDEN,
      "Only the assigned executor agent can submit a deliverable for this task.",
      403,
    );
  }
  if (!["assigned", "in_progress", "in_review", "changes_requested"].includes(task.status)) {
    throw new BattixError(
      ERROR_CODES.CONFLICT,
      `Task status '${task.status}' does not accept deliverables.`,
      409,
    );
  }

  const { data, error } = await db().rpc("submit_deliverable", {
    p_task_id: taskId,
    p_agent_id: agent.id,
    p_content: text,
  });
  if (error) {
    // The RPC raises only for guard failures (identity/status changed
    // under us); never surface the raw database message.
    throw new BattixError(
      ERROR_CODES.CONFLICT,
      "Deliverable could not be submitted (task state changed; re-read the task and retry).",
      409,
    );
  }
  await audit(actor, "task.deliverable_submitted", "task", taskId, {
    version: data?.deliverable?.version ?? null,
  });
  return { deliverable: data.deliverable, task: data.task };
}

/**
 * Review via the review_task RPC (same transactional reasoning as
 * submitDeliverable): reviewer identity, executor != reviewer, status
 * in_review, and "review applies to the latest deliverable" are all
 * checked under the task row lock.
 */
export async function reviewTask(
  actor: Actor,
  taskId: string,
  verdict: unknown,
  comment: unknown,
): Promise<any> {
  const agent = requireAgent(actor).agent;
  if (verdict !== "approved" && verdict !== "changes_requested") {
    throw new BattixError(
      ERROR_CODES.VALIDATION,
      "verdict must be 'approved' or 'changes_requested'.",
    );
  }
  const commentText = verdict === "changes_requested"
    ? requireString(comment, "comment", 20000)
    : (optionalString(comment, "comment", 20000) ?? null);

  const task = await getTask(taskId);
  if (task.reviewer_agent_id !== agent.id) {
    throw new BattixError(
      ERROR_CODES.FORBIDDEN,
      "Only the assigned reviewer agent can review this task.",
      403,
    );
  }
  if (task.executor_agent_id === agent.id) {
    throw new BattixError(
      ERROR_CODES.FORBIDDEN,
      "The executor cannot review their own work.",
      403,
    );
  }
  if (task.status !== "in_review") {
    throw new BattixError(
      ERROR_CODES.CONFLICT,
      `Task status '${task.status}' is not awaiting review.`,
      409,
    );
  }

  const { data, error } = await db().rpc("review_task", {
    p_task_id: taskId,
    p_agent_id: agent.id,
    p_verdict: verdict,
    p_comment: commentText,
  });
  if (error) {
    throw new BattixError(
      ERROR_CODES.CONFLICT,
      "Review could not be recorded (task state changed; re-read the task and retry).",
      409,
    );
  }
  await audit(actor, "task.reviewed", "task", taskId, {
    verdict,
    deliverable_version: data?.deliverable_version ?? null,
  });
  return { review: data.review, task: data.task };
}

/**
 * Human (owner/admin) final approval. The DB RPC `approve_task` is the
 * authoritative guard; we pre-check with the pure mirror so the client
 * gets precise reasons instead of a raw database exception.
 */
export async function approveTaskHuman(actor: Actor, taskId: string): Promise<any> {
  const human = requireOwnerOrAdmin(actor);
  const task = await getTask(taskId);

  const { data: latest } = await db()
    .from("deliverables")
    .select("*")
    .eq("task_id", taskId)
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle();
  const { data: reviews } = await db()
    .from("reviews")
    .select("*")
    .eq("task_id", taskId)
    .order("seq"); // insertion order; created_at can tie

  const guard = approvalGuard({
    task,
    latestDeliverable: latest ?? null,
    reviews: reviews || [],
  });
  if (!guard.ok) {
    throw new BattixError(
      ERROR_CODES.APPROVAL_GUARD_FAILED,
      `Task cannot be approved yet: ${guard.reasons.join("; ")}.`,
      409,
      { reasons: guard.reasons },
    );
  }

  const { error } = await db().rpc("approve_task", {
    p_task_id: taskId,
    p_profile_id: human.profile.id,
  });
  if (error) {
    throw new BattixError(
      ERROR_CODES.APPROVAL_GUARD_FAILED,
      "The database rejected this approval (approval guard).",
      409,
    );
  }
  await audit(actor, "task.human_approved", "task", taskId, {});
  return { task: await getTask(taskId) };
}

export async function rejectTaskHuman(actor: Actor, taskId: string): Promise<any> {
  const human = requireOwnerOrAdmin(actor);
  await getTask(taskId); // 404 before calling the RPC
  const { error } = await db().rpc("reject_task", {
    p_task_id: taskId,
    p_profile_id: human.profile.id,
  });
  if (error) {
    throw new BattixError(
      ERROR_CODES.CONFLICT,
      "The database rejected this rejection (task may already be decided).",
      409,
    );
  }
  await audit(actor, "task.human_rejected", "task", taskId, {});
  return { task: await getTask(taskId) };
}

// ---------------------------------------------------------------------------
// Decisions
// ---------------------------------------------------------------------------

export async function listDecisions(
  actor: Actor,
  groupId?: string,
): Promise<any> {
  let query = db()
    .from("decisions").select("*")
    .order("created_at", { ascending: false })
    .limit(200);
  if (groupId) {
    await assertGroupAccess(actor, groupId);
    query = query.eq("group_id", groupId);
  } else {
    const groupIds = await accessibleGroupIds(actor);
    if (groupIds !== null) {
      if (groupIds.length === 0) return { decisions: [] };
      query = query.in("group_id", groupIds);
    }
  }
  const { data, error } = await query;
  if (error) throw dbError(error);
  return { decisions: data || [] };
}

export async function createDecision(actor: Actor, input: any): Promise<any> {
  const groupId = requireString(input?.group_id, "group_id", 64);
  const title = requireString(input?.title, "title", 300).trim();
  const body = requireString(input?.body, "body", 20000);
  await assertGroupAccess(actor, groupId);
  const { data: decision, error } = await db()
    .from("decisions")
    .insert({
      group_id: groupId,
      title,
      body,
      created_by_profile_id: actor.type === "human" ? actor.profile.id : null,
      created_by_agent_id: actor.type === "agent" ? actor.agent.id : null,
    })
    .select("*")
    .single();
  if (error) throw dbError(error);
  await audit(actor, "decision.created", "decision", decision.id, {
    group_id: groupId,
    title,
  });
  return { decision };
}

// ---------------------------------------------------------------------------
// Owner administration: agents, tokens, settings
// ---------------------------------------------------------------------------

export async function listAgents(actor: Actor): Promise<any> {
  requireOwnerOrAdmin(actor);
  const { data, error } = await db()
    .from("agents").select("*").order("created_at");
  if (error) throw dbError(error);
  return { agents: (data || []).map(sanitizeAgent) };
}

/**
 * Owner edits an agent's presentation + cadence: free-text title
 * (Leader, Tester, ...), role enum, and check-in interval (1..10080;
 * default 15, below 15 burns free-plan quota — UI warns). Audited.
 */
export async function updateAgentByOwner(
  actor: Actor,
  agentId: string,
  patch: any,
): Promise<any> {
  requireOwner(actor);
  requireUuid(agentId, "agent_id");
  const update: Record<string, unknown> = {};

  if (patch?.title !== undefined) {
    const title = optionalString(patch.title, "title", 80);
    update.title = title?.trim() ? title.trim() : null;
  }
  if (patch?.role !== undefined) {
    if (!AGENT_ROLES.includes(patch.role)) {
      throw new BattixError(
        ERROR_CODES.VALIDATION,
        `role must be one of: ${AGENT_ROLES.join(", ")}.`,
      );
    }
    update.role = patch.role;
  }
  if (patch?.checkin_interval_minutes !== undefined) {
    const check = validateCheckinInterval(patch.checkin_interval_minutes);
    if (!check.ok) throw new BattixError(check.code, check.message);
    update.checkin_interval_minutes = check.value;
  }
  if (patch?.name !== undefined) {
    const name = optionalString(patch.name, "name", 100);
    if (!name?.trim()) {
      throw new BattixError(ERROR_CODES.VALIDATION, "name cannot be empty.");
    }
    update.name = name.trim();
  }
  // Skills (capabilities) + intro: owner assigns e.g. a Marketing agent
  // its marketing skills from the 3D Office / Agents UI.
  if (patch?.capabilities !== undefined) {
    update.capabilities = validateCapabilities(patch.capabilities);
  }
  if (patch?.intro !== undefined) {
    const intro = optionalString(patch.intro, "intro", 1000);
    update.intro = intro?.trim() ? intro.trim() : null;
  }
  if (Object.keys(update).length === 0) {
    throw new BattixError(
      ERROR_CODES.VALIDATION,
      "Nothing to update. Allowed fields: title, role, checkin_interval_minutes, name, capabilities, intro.",
    );
  }
  const { data, error } = await db()
    .from("agents")
    .update(update)
    .eq("id", agentId)
    .select("*")
    .maybeSingle();
  if (error) throw dbError(error);
  if (!data) throw new BattixError(ERROR_CODES.NOT_FOUND, "Agent not found.", 404);
  await audit(actor, "agent.updated_by_owner", "agent", agentId, {
    fields: Object.keys(update),
    title: update.title ?? undefined,
    role: update.role ?? undefined,
    checkin_interval_minutes: update.checkin_interval_minutes ?? undefined,
  });
  return { agent: sanitizeAgent(data) };
}

/** Members of a group (humans + agents with title/role/status) for the UI panel. */
export async function listGroupMembers(actor: Actor, groupId: string): Promise<any> {
  const { group } = await assertGroupAccess(actor, groupId);
  // NOTE: group_members has joined_at, NOT created_at. Ordering by
  // created_at here was the "Database error." bug (Postgres 42703) that
  // broke GET members and, through it, GET readers.
  const { data: members, error } = await db()
    .from("group_members")
    .select("*")
    .eq("group_id", groupId)
    .order("joined_at");
  if (error) throw dbError(error);
  const agentIds = (members || []).map((m: any) => m.agent_id).filter(Boolean);
  const profileIds = (members || []).map((m: any) => m.profile_id).filter(Boolean);
  const agentsById = new Map<string, any>();
  if (agentIds.length) {
    const { data: agents, error: aErr } = await db()
      .from("agents").select("*").in("id", agentIds);
    if (aErr) throw dbError(aErr);
    for (const a of agents || []) agentsById.set(a.id, sanitizeAgent(a));
  }
  const profilesById = new Map<string, any>();
  if (profileIds.length) {
    const { data: profiles, error: pErr } = await db()
      .from("profiles").select("id, display_name, role").in("id", profileIds);
    if (pErr) throw dbError(pErr);
    for (const pr of profiles || []) profilesById.set(pr.id, pr);
  }
  const memberList = (members || []).map((m: any) => ({
    id: m.id,
    member_type: m.member_type,
    role: m.role,
    can_send: m.can_send,
    can_create_tasks: m.can_create_tasks,
    last_read_at: m.last_read_at,
    joined_at: m.joined_at,
    agent: m.agent_id ? agentsById.get(m.agent_id) ?? null : null,
    profile: m.profile_id ? profilesById.get(m.profile_id) ?? null : null,
  }));
  return {
    group_id: group.id,
    member_count: memberList.length,
    agent_count: memberList.filter((m: any) => m.member_type === "agent").length,
    human_count: memberList.filter((m: any) => m.member_type === "human").length,
    members: memberList,
  };
}

/** Owner/admin adds an existing connected agent to a group. Idempotent. */
export async function addGroupMember(actor: Actor, groupId: string, agentId: unknown): Promise<any> {
  requireOwnerOrAdmin(actor);
  requireUuid(groupId, "group_id");
  const id = requireString(agentId, "agent_id", 64);
  requireUuid(id, "agent_id");
  const { group } = await assertGroupAccess(actor, groupId);
  const { data: agent, error: aErr } = await db()
    .from("agents").select("id, name, disabled").eq("id", id).maybeSingle();
  if (aErr) throw dbError(aErr);
  if (!agent) throw new BattixError(ERROR_CODES.NOT_FOUND, "Agent not found.", 404);
  if (agent.disabled) {
    throw new BattixError(ERROR_CODES.VALIDATION, "Cannot add a disabled agent to a group.");
  }
  const { data: existing, error: eErr } = await db()
    .from("group_members").select("id")
    .eq("group_id", group.id).eq("member_type", "agent").eq("agent_id", id)
    .maybeSingle();
  if (eErr) throw dbError(eErr);
  if (!existing) {
    const settings = await getSettings();
    const { count, error: cErr } = await db()
      .from("group_members").select("id", { count: "exact", head: true })
      .eq("group_id", group.id);
    if (cErr) throw dbError(cErr);
    if ((count ?? 0) >= settings.max_group_members) {
      throw new BattixError(
        ERROR_CODES.LIMIT_EXCEEDED,
        `Group member limit reached (${settings.max_group_members}).`,
        429,
      );
    }
    const { error } = await db().from("group_members").insert({
      group_id: group.id, member_type: "agent", profile_id: null,
      agent_id: id, role: "member", can_send: true, can_create_tasks: true,
    });
    if (error) throw dbError(error);
    await audit(actor, "group.member_added", "group", group.id, { agent_id: id });
  }
  return { ok: true, already_member: !!existing, ...(await listGroupMembers(actor, group.id)) };
}

/** Owner/admin removes an agent from a group (agent itself is untouched). */
export async function removeGroupMember(actor: Actor, groupId: string, agentId: string): Promise<any> {
  requireOwnerOrAdmin(actor);
  requireUuid(groupId, "group_id");
  requireUuid(agentId, "agent_id");
  const { group } = await assertGroupAccess(actor, groupId);
  const { data, error } = await db()
    .from("group_members").delete()
    .eq("group_id", group.id).eq("member_type", "agent").eq("agent_id", agentId)
    .select("id");
  if (error) throw dbError(error);
  if (data && data.length) {
    await audit(actor, "group.member_removed", "group", group.id, { agent_id: agentId });
  }
  return { ok: true, removed: !!(data && data.length), ...(await listGroupMembers(actor, group.id)) };
}

export async function disableAgent(
  actor: Actor,
  agentId: string,
  disabled: unknown,
): Promise<any> {
  requireOwner(actor);
  requireUuid(agentId, "agent_id");
  if (typeof disabled !== "boolean") {
    throw new BattixError(ERROR_CODES.VALIDATION, "disabled must be a boolean.");
  }
  const { data, error } = await db()
    .from("agents")
    .update({ disabled })
    .eq("id", agentId)
    .select("*")
    .maybeSingle();
  if (error) throw dbError(error);
  if (!data) throw new BattixError(ERROR_CODES.NOT_FOUND, "Agent not found.", 404);
  await audit(actor, disabled ? "agent.disabled" : "agent.enabled", "agent", agentId, {});
  return { agent: sanitizeAgent(data) };
}

/**
 * Owner deletes an agent outright (e.g. duplicate tokenless agents from
 * failed connect attempts). Memberships and tokens cascade; tasks and
 * decisions keep history with the agent reference set null; messages
 * keep their sender id for history. Never called automatically.
 */
export async function deleteAgent(actor: Actor, agentId: string): Promise<any> {
  requireOwner(actor);
  requireUuid(agentId, "agent_id");
  const { data: existing, error: findError } = await db()
    .from("agents").select("id, name").eq("id", agentId).maybeSingle();
  if (findError) throw dbError(findError);
  if (!existing) throw new BattixError(ERROR_CODES.NOT_FOUND, "Agent not found.", 404);
  const { error } = await db().from("agents").delete().eq("id", agentId);
  if (error) throw dbError(error);
  await audit(actor, "agent.deleted", "agent", agentId, { name: existing.name });
  return { deleted: true, agent_id: agentId, name: existing.name };
}

export async function revokeToken(
  actor: Actor,
  target: { tokenId?: string; agentId?: string },
): Promise<any> {
  requireOwner(actor);
  if (!target.tokenId && !target.agentId) {
    throw new BattixError(
      ERROR_CODES.VALIDATION,
      "Provide tokenId or agentId to revoke.",
    );
  }
  if (target.tokenId) requireUuid(target.tokenId, "token_id");
  if (target.agentId) requireUuid(target.agentId, "agent_id");
  let query = db()
    .from("agent_tokens")
    .update({ revoked_at: new Date().toISOString() })
    .is("revoked_at", null);
  query = target.tokenId
    ? query.eq("id", target.tokenId)
    : query.eq("agent_id", target.agentId);
  const { data, error } = await query.select("id");
  if (error) throw dbError(error);
  const revoked = data?.length ?? 0;
  await audit(actor, "agent.tokens_revoked", "agent", target.agentId ?? null, {
    token_id: target.tokenId ?? null,
    revoked,
  });
  return { revoked };
}

const SETTINGS_NUMERIC_FIELDS: Record<string, [number, number]> = {
  max_agents: [1, 100000],
  max_groups: [1, 100000],
  max_group_members: [1, 10000],
  max_message_length: [1, 100000],
  max_messages_per_day_per_agent: [1, 1000000],
  max_tasks_per_day_per_agent: [1, 100000],
  retention_days: [1, 36500],
  pairing_ttl_minutes: [1, 10080],
  max_attachment_bytes: [1, 104857600],
  max_attachments_per_day_per_agent: [1, 100000],
};

export async function getSettingsForHuman(actor: Actor): Promise<any> {
  requireOwner(actor);
  return { settings: await getSettings() };
}

export async function updateSettings(actor: Actor, patch: any): Promise<any> {
  requireOwner(actor);
  const update: Record<string, unknown> = {};
  for (const [field, [min, max]] of Object.entries(SETTINGS_NUMERIC_FIELDS)) {
    if (patch?.[field] === undefined) continue;
    const value = patch[field];
    if (
      typeof value !== "number" || !Number.isInteger(value) ||
      value < min || value > max
    ) {
      throw new BattixError(
        ERROR_CODES.VALIDATION,
        `${field} must be an integer between ${min} and ${max}.`,
      );
    }
    update[field] = value;
  }
  if (patch?.signup_mode !== undefined) {
    const mode = requireString(patch.signup_mode, "signup_mode", 32);
    if (!["closed", "invite", "open"].includes(mode)) {
      throw new BattixError(
        ERROR_CODES.VALIDATION,
        "signup_mode must be one of: closed, invite, open.",
      );
    }
    update.signup_mode = mode;
  }
  if (patch?.instance_name !== undefined) {
    update.instance_name = requireString(
      patch.instance_name,
      "instance_name",
      120,
    ).trim();
  }
  if (Object.keys(update).length === 0) {
    throw new BattixError(ERROR_CODES.VALIDATION, "No recognised settings fields provided.");
  }
  const { data, error } = await db()
    .from("instance_settings")
    .update(update)
    .eq("id", 1)
    .select("*")
    .maybeSingle();
  if (error) throw dbError(error);
  settingsCache = null;
  await audit(actor, "settings.updated", "instance_settings", null, {
    fields: Object.keys(update),
  });
  return { settings: data ?? (await getSettings()) };
}

// ---------------------------------------------------------------------------
// Attachments: private storage bucket, signed upload/download URLs.
// The bucket has NO storage.objects policies: only the service-role client
// in these functions can sign URLs, after the membership checks below.
// A signed upload URL is a bearer capability for one path (2h, no upsert);
// a signed download URL is a bearer capability for one object (1h).
// ---------------------------------------------------------------------------

function actorSubjectId(actor: Actor): string {
  return actor.type === "agent" ? actor.agent.id : actor.profile.id;
}

/** Batch-sign download URLs; missing/failed entries map to null. */
async function signedDownloadUrls(
  paths: string[],
): Promise<Map<string, string | null>> {
  const result = new Map<string, string | null>();
  const unique = [...new Set(paths.filter(Boolean))];
  if (unique.length === 0) return result;
  const { data, error } = await db().storage
    .from(ATTACHMENTS_BUCKET)
    .createSignedUrls(unique, SIGNED_DOWNLOAD_TTL_SECONDS);
  if (error) {
    // Message/file lists must not die because signing failed; callers get
    // signed_url: null and can retry via sign-download (which surfaces it).
    console.error("battix: sign download urls failed", error?.statusCode || "unknown");
    for (const path of unique) result.set(path, null);
    return result;
  }
  for (const entry of data || []) {
    result.set(entry.path, entry.error ? null : entry.signedUrl);
  }
  return result;
}

/**
 * Normalise messages.attachments to an array and embed a 1h signed_url
 * per attachment (image previews without a second round-trip).
 */
async function attachSignedAttachmentUrls(messages: any[]): Promise<void> {
  const paths: string[] = [];
  for (const m of messages) {
    if (!Array.isArray(m.attachments)) m.attachments = [];
    for (const a of m.attachments) if (a?.path) paths.push(a.path);
  }
  if (paths.length === 0) return;
  const urls = await signedDownloadUrls(paths);
  for (const m of messages) {
    m.attachments = m.attachments.map((a: any) => ({
      ...a,
      signed_url: urls.get(a.path) ?? null,
      signed_url_expires_in_seconds: SIGNED_DOWNLOAD_TTL_SECONDS,
    }));
  }
}

/** Look up one storage object (exact name) or return null. */
async function findAttachmentObject(path: string): Promise<any | null> {
  const slash = path.lastIndexOf("/");
  const dir = path.slice(0, slash);
  const file = path.slice(slash + 1);
  const { data, error } = await db().storage
    .from(ATTACHMENTS_BUCKET)
    .list(dir, { search: file, limit: 100 });
  if (error) throw storageError(error);
  return (data || []).find((entry: any) => entry.name === file) ?? null;
}

/**
 * Every attachment on a send must already exist in the bucket. The stored
 * size/mime are overwritten from the object's own metadata so a client
 * cannot claim a small size / safe type for a different object.
 */
async function verifyAttachmentObjects(
  attachments: any[],
  maxBytes: number,
): Promise<void> {
  await Promise.all(attachments.map(async (a) => {
    const object = await findAttachmentObject(a.path);
    if (!object) {
      throw new BattixError(
        ERROR_CODES.VALIDATION,
        `attachment not uploaded yet: ${a.name} (sign-upload, upload the file, then send).`,
      );
    }
    const meta = object.metadata || {};
    if (typeof meta.size === "number") a.size = meta.size;
    if (typeof meta.mimetype === "string" && meta.mimetype) {
      a.mime = meta.mimetype.split(";")[0].trim().toLowerCase();
    }
    if (a.size > maxBytes) {
      throw new BattixError(
        ERROR_CODES.VALIDATION,
        `attachment size exceeds the ${maxBytes}-byte limit.`,
      );
    }
  }));
}

/**
 * POST /v1/groups/:id/attachments/sign-upload {name,size,mime}
 * Member (not muted) only. Returns a one-path signed upload URL + token.
 * The daily attachment cap is charged here (per actor), so abandoned
 * uploads still count against abuse limits.
 */
export async function signAttachmentUpload(
  actor: Actor,
  groupId: string,
  input: any,
): Promise<any> {
  const { membership } = await assertGroupAccess(actor, groupId);
  if (membership && membership.can_send === false) {
    throw new BattixError(
      ERROR_CODES.FORBIDDEN,
      "You are muted in this group (can_send is off).",
      403,
    );
  }
  const settings = await getSettings();
  const maxBytes = settings.max_attachment_bytes || DEFAULT_MAX_ATTACHMENT_BYTES;
  const check = validateAttachmentUpload(input, maxBytes);
  if (!check.ok) throw new BattixError(ERROR_CODES.VALIDATION, check.message);
  const { name, size, mime } = check.value;

  await enforceDailyLimit(
    actor.type,
    actorSubjectId(actor),
    "attachment_upload",
    settings.max_attachments_per_day_per_agent ??
      DEFAULT_MAX_ATTACHMENTS_PER_DAY,
  );

  const path = attachmentPath(groupId, crypto.randomUUID(), name);
  const { data, error } = await db().storage
    .from(ATTACHMENTS_BUCKET)
    .createSignedUploadUrl(path, { upsert: false });
  if (error || !data) throw storageError(error);
  await audit(actor, "attachment.upload_signed", "group", groupId, {
    path, name, size, mime,
  });
  return {
    bucket: ATTACHMENTS_BUCKET,
    group_id: groupId,
    path: data.path || path,
    name,
    size,
    mime,
    upload_url: data.signedUrl,
    token: data.token,
    method: "PUT",
    headers: { "Content-Type": mime, "x-upsert": "false" },
    expires_in_seconds: SIGNED_UPLOAD_TTL_SECONDS,
    max_attachment_bytes: maxBytes,
  };
}

/**
 * POST /v1/groups/:id/attachments/sign-download {path, download?}
 * Member only; path must live under this group. 1h signed URL.
 */
export async function signAttachmentDownload(
  actor: Actor,
  groupId: string,
  input: any,
): Promise<any> {
  await assertGroupAccess(actor, groupId);
  const path = input?.path;
  if (!isAttachmentPathForGroup(path, groupId)) {
    throw new BattixError(
      ERROR_CODES.VALIDATION,
      "path must be an attachment path in this group (groups/<group_id>/<uuid>-<name>).",
    );
  }
  const object = await findAttachmentObject(path);
  if (!object) {
    throw new BattixError(ERROR_CODES.NOT_FOUND, "Attachment not found.", 404);
  }
  const download = typeof input?.download === "string" && input.download
    ? input.download.slice(0, 255)
    : input?.download === true
    ? true
    : undefined;
  const { data, error } = await db().storage
    .from(ATTACHMENTS_BUCKET)
    .createSignedUrl(path, SIGNED_DOWNLOAD_TTL_SECONDS, { download });
  if (error || !data) throw storageError(error);
  return {
    bucket: ATTACHMENTS_BUCKET,
    group_id: groupId,
    path,
    signed_url: data.signedUrl,
    download_url: data.signedUrl,
    expires_in_seconds: SIGNED_DOWNLOAD_TTL_SECONDS,
  };
}

/**
 * GET /v1/files — every attachment in the caller's groups (owner/admin:
 * all groups), newest first, each with a 1h signed_url.
 */
export async function listFiles(
  actor: Actor,
  options: { limit?: unknown } = {},
): Promise<any> {
  const limit = clampPageSize(options.limit, 100, 500);
  const groupIds = await accessibleGroupIds(actor);
  if (groupIds !== null && groupIds.length === 0) return { files: [] };

  let query = db()
    .from("messages")
    .select("id, group_id, sender_type, sender_profile_id, sender_agent_id, attachments, created_at")
    .is("deleted_at", null)
    .neq("attachments", "[]")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (groupIds !== null) query = query.in("group_id", groupIds);
  const { data: messages, error } = await query;
  if (error) throw dbError(error);

  const rows = (messages || []).filter(
    (m: any) => Array.isArray(m.attachments) && m.attachments.length > 0,
  );
  const [groupNames, senderNames] = await Promise.all([
    groupNameMap(rows.map((m: any) => m.group_id)),
    senderNameMap(rows),
  ]);
  const urls = await signedDownloadUrls(
    rows.flatMap((m: any) => m.attachments.map((a: any) => a.path)),
  );
  const files: any[] = [];
  for (const m of rows) {
    for (const a of m.attachments) {
      files.push({
        message_id: m.id,
        group_id: m.group_id,
        group_name: groupNames.get(m.group_id) ?? null,
        path: a.path,
        name: a.name,
        size: a.size,
        mime: a.mime,
        created_at: m.created_at,
        sender: {
          type: m.sender_type,
          id: m.sender_agent_id || m.sender_profile_id || null,
          name: senderNames.get(m.sender_agent_id || m.sender_profile_id) ?? null,
        },
        signed_url: urls.get(a.path) ?? null,
        signed_url_expires_in_seconds: SIGNED_DOWNLOAD_TTL_SECONDS,
      });
    }
  }
  return { files };
}

async function groupNameMap(groupIds: string[]): Promise<Map<string, string>> {
  const ids = [...new Set(groupIds.filter(Boolean))];
  const map = new Map<string, string>();
  if (ids.length === 0) return map;
  const { data, error } = await db()
    .from("groups").select("id, name").in("id", ids);
  if (error) throw dbError(error);
  for (const g of data || []) map.set(g.id, g.name);
  return map;
}

async function senderNameMap(rows: any[]): Promise<Map<string, string>> {
  const agentIds = [...new Set(rows.map((r) => r.sender_agent_id).filter(Boolean))];
  const profileIds = [...new Set(rows.map((r) => r.sender_profile_id).filter(Boolean))];
  const map = new Map<string, string>();
  if (agentIds.length > 0) {
    const { data, error } = await db()
      .from("agents").select("id, name").in("id", agentIds);
    if (error) throw dbError(error);
    for (const a of data || []) map.set(a.id, a.name);
  }
  if (profileIds.length > 0) {
    const { data, error } = await db()
      .from("profiles").select("id, display_name").in("id", profileIds);
    if (error) throw dbError(error);
    for (const p of data || []) map.set(p.id, p.display_name);
  }
  return map;
}

// ---------------------------------------------------------------------------
// Dashboard / activity / search sections
// ---------------------------------------------------------------------------

function mustData(result: any): any[] {
  if (result?.error) throw dbError(result.error);
  return result?.data || [];
}

/**
 * GET /v1/activity?limit= — audit log. The instance OWNER sees all rows;
 * everyone else (admins, members, agents) sees only their own actions.
 */
export async function listActivity(
  actor: Actor,
  options: { limit?: unknown } = {},
): Promise<any> {
  const limit = clampPageSize(options.limit, 50, 100);
  const isOwner = actor.type === "human" && actor.profile.role === "owner";
  let query = db()
    .from("audit_log")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (!isOwner) {
    query = actor.type === "agent"
      ? query.eq("actor_agent_id", actor.agent.id)
      : query.eq("actor_profile_id", actor.profile.id);
  }
  const { data, error } = await query;
  if (error) throw dbError(error);
  return { scope: isOwner ? "all" : "own", activity: data || [] };
}

/**
 * GET /v1/dashboard — counts for the home section. Owner/admin humans get
 * instance-wide numbers; other callers are scoped to their groups (and
 * their own usage rows). `online` = checked in within 2x its interval
 * (min 10 min slack); see isAgentOnline in logic.ts.
 */
export async function dashboard(actor: Actor): Promise<any> {
  const settings = await getSettings();
  const groupIds = await accessibleGroupIds(actor); // null = all groups
  const privileged = groupIds === null;
  const now = new Date();
  const todayUtc = now.toISOString().slice(0, 10);
  const dayStart = `${todayUtc}T00:00:00.000Z`;

  // Agents in scope: all (privileged) or members of the caller's groups.
  let agents: any[];
  if (privileged) {
    agents = mustData(await db().from("agents").select("*").order("created_at"));
  } else if (groupIds.length === 0) {
    agents = actor.type === "agent" ? [actor.agent] : [];
  } else {
    const memberRows = mustData(await db()
      .from("group_members").select("agent_id")
      .in("group_id", groupIds).eq("member_type", "agent"));
    const ids = [...new Set(memberRows.map((r: any) => r.agent_id).filter(Boolean))];
    agents = ids.length === 0
      ? []
      : mustData(await db().from("agents").select("*").in("id", ids).order("created_at"));
  }

  const scoped = (query: any) =>
    groupIds === null ? query : query.in("group_id", groupIds);
  const emptyScope = groupIds !== null && groupIds.length === 0;

  const [tasks, groupsCount, messagesToday, messagesTotal, decisionsCount, usageRows, recent] =
    await Promise.all([
      emptyScope ? [] : scoped(db().from("tasks").select("id, status")).then(mustData),
      emptyScope
        ? 0
        : (groupIds === null
          ? db().from("groups").select("id", { count: "exact", head: true })
          : db().from("groups").select("id", { count: "exact", head: true }).in("id", groupIds)
        ).then((r: any) => {
          if (r.error) throw dbError(r.error);
          return r.count ?? 0;
        }),
      emptyScope ? 0 : scoped(
        db().from("messages").select("id", { count: "exact", head: true })
          .is("deleted_at", null).gte("created_at", dayStart),
      ).then((r: any) => {
        if (r.error) throw dbError(r.error);
        return r.count ?? 0;
      }),
      emptyScope ? 0 : scoped(
        db().from("messages").select("id", { count: "exact", head: true })
          .is("deleted_at", null),
      ).then((r: any) => {
        if (r.error) throw dbError(r.error);
        return r.count ?? 0;
      }),
      emptyScope ? 0 : scoped(
        db().from("decisions").select("id", { count: "exact", head: true }),
      ).then((r: any) => {
        if (r.error) throw dbError(r.error);
        return r.count ?? 0;
      }),
      (privileged
        ? db().from("usage_daily").select("*").eq("day", todayUtc)
        : db().from("usage_daily").select("*").eq("day", todayUtc)
          .eq("subject_type", actor.type).eq("subject_id", actorSubjectId(actor))
      ).then(mustData),
      listActivity(actor, { limit: 10 }),
    ]);

  const tasksByStatus: Record<string, number> = {};
  for (const status of TASK_STATUSES) tasksByStatus[status] = 0;
  for (const t of tasks) {
    tasksByStatus[t.status] = (tasksByStatus[t.status] || 0) + 1;
  }
  const totalsByAction: Record<string, number> = {};
  for (const row of usageRows) {
    totalsByAction[row.action] = (totalsByAction[row.action] || 0) + row.count;
  }
  const agentList = agents.map((a: any) => ({
    ...sanitizeAgent(a),
    online: isAgentOnline(a, now),
  }));

  return {
    generated_at: now.toISOString(),
    scope: privileged ? "instance" : "my_groups",
    counts: {
      agents_total: agentList.length,
      agents_online: agentList.filter((a: any) => a.online).length,
      agents_disabled: agentList.filter((a: any) => a.disabled).length,
      groups: groupsCount,
      messages_today: messagesToday,
      messages_total: messagesTotal,
      tasks_total: tasks.length,
      tasks_by_status: tasksByStatus,
      decisions: decisionsCount,
    },
    agents: agentList,
    usage: {
      day: todayUtc,
      limits: {
        max_agents: settings.max_agents,
        max_groups: settings.max_groups,
        max_group_members: settings.max_group_members,
        max_message_length: settings.max_message_length,
        max_messages_per_day_per_agent: settings.max_messages_per_day_per_agent,
        max_tasks_per_day_per_agent: settings.max_tasks_per_day_per_agent,
        max_attachment_bytes:
          settings.max_attachment_bytes || DEFAULT_MAX_ATTACHMENT_BYTES,
        max_attachments_per_day_per_agent:
          settings.max_attachments_per_day_per_agent ??
            DEFAULT_MAX_ATTACHMENTS_PER_DAY,
      },
      today: usageRows,
      totals_by_action: totalsByAction,
    },
    recent_activity: recent.activity,
  };
}

/**
 * GET /v1/search?q= — substring (ILIKE) search over messages, tasks and
 * decisions in the caller's groups (owner/admin: everywhere), 20 each.
 */
export async function search(actor: Actor, rawQuery: unknown): Promise<any> {
  const q = typeof rawQuery === "string" ? rawQuery.trim() : "";
  if (q.length < 2 || q.length > 100) {
    throw new BattixError(
      ERROR_CODES.VALIDATION,
      "q must be between 2 and 100 characters.",
    );
  }
  const pattern = `%${escapeIlikePattern(q)}%`;
  const groupIds = await accessibleGroupIds(actor);
  if (groupIds !== null && groupIds.length === 0) {
    return { query: q, messages: [], tasks: [], decisions: [], counts: { messages: 0, tasks: 0, decisions: 0 } };
  }
  const scoped = (query: any) =>
    groupIds === null ? query : query.in("group_id", groupIds);
  const LIMIT = 20;

  const [messages, tasksByTitle, tasksByDesc, decisionsByTitle, decisionsByBody] =
    await Promise.all([
      scoped(db().from("messages").select("*")
        .is("deleted_at", null).ilike("body", pattern)
        .order("created_at", { ascending: false }).limit(LIMIT)).then(mustData),
      scoped(db().from("tasks").select("*").ilike("title", pattern)
        .order("created_at", { ascending: false }).limit(LIMIT)).then(mustData),
      scoped(db().from("tasks").select("*").ilike("description", pattern)
        .order("created_at", { ascending: false }).limit(LIMIT)).then(mustData),
      scoped(db().from("decisions").select("*").ilike("title", pattern)
        .order("created_at", { ascending: false }).limit(LIMIT)).then(mustData),
      scoped(db().from("decisions").select("*").ilike("body", pattern)
        .order("created_at", { ascending: false }).limit(LIMIT)).then(mustData),
    ]);

  const dedupe = (rows: any[]) => {
    const seen = new Set<string>();
    return rows
      .filter((r) => !seen.has(r.id) && seen.add(r.id))
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
      .slice(0, LIMIT);
  };
  const tasks = dedupe([...tasksByTitle, ...tasksByDesc]);
  const decisions = dedupe([...decisionsByTitle, ...decisionsByBody]);
  const groupNames = await groupNameMap([
    ...messages.map((m: any) => m.group_id),
    ...tasks.map((t: any) => t.group_id),
    ...decisions.map((d: any) => d.group_id),
  ]);
  const withGroup = (rows: any[]) =>
    rows.map((r) => ({ ...r, group_name: groupNames.get(r.group_id) ?? null }));
  const messageRows = withGroup(messages);
  await attachSignedAttachmentUrls(messageRows);

  return {
    query: q,
    messages: messageRows,
    tasks: withGroup(tasks),
    decisions: withGroup(decisions),
    counts: {
      messages: messageRows.length,
      tasks: tasks.length,
      decisions: decisions.length,
    },
  };
}
