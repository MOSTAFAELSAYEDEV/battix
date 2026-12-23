// BATTIX pure logic — no Deno-specific APIs, no imports.
// Web Crypto (crypto.subtle / crypto.getRandomValues) is available in both
// Deno (Supabase Edge Functions) and Node >= 19, so this file is unit-tested
// directly with `node --test tests-node/` (Node type-stripping).
// Keep this file erasable-syntax-only: no enums, namespaces, or parameter
// properties, or Node will refuse to strip it.

export const MIN_CHECKIN_INTERVAL_MINUTES = 1;
// Default stays 15: fast polling burns Supabase free-plan Edge quota
// (~43k calls/month per agent at 1 min vs a 500k/month quota). Owners may
// lower an agent to 1 minute knowingly; the UI warns below 15.
export const DEFAULT_CHECKIN_INTERVAL_MINUTES = 15;
export const MAX_CHECKIN_INTERVAL_MINUTES = 7 * 24 * 60; // one week
export const AGENT_TOKEN_PREFIX = "battix_";
export const MAX_PAGE_SIZE = 100;

export const SUPPORTED_MCP_PROTOCOL_VERSIONS = [
  "2025-03-26",
  "2025-06-18",
  "2024-11-05",
] as const;
export const DEFAULT_MCP_PROTOCOL_VERSION = "2025-03-26";

/** Stable machine-readable error codes returned as { error: { code, message } }. */
export const ERROR_CODES = {
  BAD_REQUEST: "bad_request",
  VALIDATION: "validation_error",
  UNAUTHORIZED: "unauthorized",
  FORBIDDEN: "forbidden",
  FORBIDDEN_HUMAN_ONLY: "forbidden_human_only",
  FORBIDDEN_AGENT_ONLY: "forbidden_agent_only",
  NOT_FOUND: "not_found",
  METHOD_NOT_ALLOWED: "method_not_allowed",
  CONFLICT: "conflict",
  RATE_LIMITED: "rate_limited",
  LIMIT_EXCEEDED: "limit_exceeded",
  INVALID_PAIRING_CODE: "invalid_pairing_code",
  CHECKIN_INTERVAL_TOO_SHORT: "checkin_interval_too_short",
  APPROVAL_GUARD_FAILED: "approval_guard_failed",
  INTERNAL: "internal_error",
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

/** Error carrying a stable code + HTTP status. Safe to surface to clients. */
export class BattixError extends Error {
  code: string;
  status: number;
  details: Record<string, unknown> | undefined;

  constructor(
    code: string,
    message: string,
    status = 400,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "BattixError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

// ---------------------------------------------------------------------------
// Hashing / tokens / pairing codes
// ---------------------------------------------------------------------------

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
}

/** SHA-256 hex digest of a UTF-8 string. Used to store tokens/codes hashed. */
export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(input),
  );
  return bytesToHex(new Uint8Array(digest));
}

/** HMAC-SHA256 hex digest. Used to sign webhook deliveries. */
export async function hmacSha256Hex(
  secret: string,
  payload: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(payload),
  );
  return bytesToHex(new Uint8Array(sig));
}

function base64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * New agent API token: `battix_` + 32 random bytes, base64url (43 chars).
 * Only its SHA-256 hash is stored; the token itself is shown exactly once.
 */
export function generateToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return AGENT_TOKEN_PREFIX + base64Url(bytes);
}

// Unambiguous alphabet: no 0/O, 1/I/L — codes are read aloud / retyped by hand.
const PAIRING_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

function randomFromAlphabet(alphabet: string, length: number): string {
  // Rejection sampling to avoid modulo bias.
  const limit = Math.floor(256 / alphabet.length) * alphabet.length;
  let out = "";
  while (out.length < length) {
    const buf = new Uint8Array(length * 2);
    crypto.getRandomValues(buf);
    for (const b of buf) {
      if (b >= limit) continue;
      out += alphabet[b % alphabet.length];
      if (out.length === length) break;
    }
  }
  return out;
}

/**
 * Human-friendly one-time pairing code, e.g. `BATTIX-K7QX-4MNP-9TZD`.
 * 12 chars from a 31-char alphabet ≈ 59.4 bits of entropy. The redeem
 * endpoint is unauthenticated and its IP throttle is only per-isolate
 * best-effort, so the code itself must carry the guessing resistance;
 * it is also single-use and short-lived (pairing_ttl_minutes).
 * Only its SHA-256 hash is stored; the code is shown exactly once.
 */
export function generatePairingCode(): string {
  const a = randomFromAlphabet(PAIRING_ALPHABET, 4);
  const b = randomFromAlphabet(PAIRING_ALPHABET, 4);
  const c = randomFromAlphabet(PAIRING_ALPHABET, 4);
  return `BATTIX-${a}-${b}-${c}`;
}

/** Canonical form for hashing/lookup: trimmed, upper-case. */
export function normalizePairingCode(code: string): string {
  return code.trim().toUpperCase();
}

export type PairingState = {
  expires_at: string | Date;
  used_at: string | Date | null;
};

/** A pairing code is usable iff unused and not yet expired. */
export function isPairingUsable(
  pairing: PairingState,
  now: Date = new Date(),
): boolean {
  if (pairing.used_at) return false;
  const expires = pairing.expires_at instanceof Date
    ? pairing.expires_at
    : new Date(pairing.expires_at);
  if (Number.isNaN(expires.getTime())) return false;
  return expires.getTime() > now.getTime();
}

// ---------------------------------------------------------------------------
// Slugs / mentions
// ---------------------------------------------------------------------------

/** URL/mention-safe slug from a display name. Never empty. */
export function slugify(name: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "") // strip combining accents
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
  return slug || "agent";
}

export type MentionableAgent = {
  id: string;
  name: string;
  slug: string;
};

const WORD_CHAR = /[A-Za-z0-9_-]/;

/**
 * Find mentioned agents in a message body. Matches `@slug` and `@Full Name`
 * case-insensitively. The `@` must not be preceded by a word character (so
 * `someone@slug` in an email-like string does not match) and the match must
 * not be followed by a word character (so `@sluggy` does not match `slug`).
 * Returns agent ids, de-duplicated, in order of first appearance.
 */
export function parseMentions(
  body: string,
  agents: MentionableAgent[],
): string[] {
  if (!body || agents.length === 0) return [];

  // Candidate labels per agent: slug and full name. Longest first so that
  // "@Mostafa Elsayed" wins over a shorter overlapping name.
  type Candidate = { label: string; agentId: string };
  const candidates: Candidate[] = [];
  for (const agent of agents) {
    if (agent.slug) {
      candidates.push({ label: agent.slug.toLowerCase(), agentId: agent.id });
    }
    if (agent.name && agent.name.toLowerCase() !== agent.slug?.toLowerCase()) {
      candidates.push({ label: agent.name.toLowerCase(), agentId: agent.id });
    }
  }
  candidates.sort((a, b) => b.label.length - a.label.length);

  const lower = body.toLowerCase();
  const found: string[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < body.length; i++) {
    if (body[i] !== "@") continue;
    if (i > 0 && WORD_CHAR.test(body[i - 1])) continue; // email-like, skip
    for (const cand of candidates) {
      if (!lower.startsWith(cand.label, i + 1)) continue;
      const after = body[i + 1 + cand.label.length];
      if (after !== undefined && WORD_CHAR.test(after)) continue;
      if (!seen.has(cand.agentId)) {
        seen.add(cand.agentId);
        found.push(cand.agentId);
      }
      break; // longest match at this position wins
    }
  }
  return found;
}

// ---------------------------------------------------------------------------
// Limits / validation
// ---------------------------------------------------------------------------

export type CheckinValidation =
  | { ok: true; value: number }
  | { ok: false; code: string; message: string };

/**
 * Agent check-in interval: minimum 1 minute, default 15. Intervals below
 * 15 are allowed at the owner's request but burn free-plan Edge quota
 * fast, so the UI warns; the server only enforces the 1-minute floor.
 */
export function validateCheckinInterval(minutes: unknown): CheckinValidation {
  const value = typeof minutes === "string" ? Number(minutes) : minutes;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return {
      ok: false,
      code: ERROR_CODES.VALIDATION,
      message: "checkin_interval_minutes must be a number of minutes.",
    };
  }
  const rounded = Math.round(value);
  if (rounded < MIN_CHECKIN_INTERVAL_MINUTES) {
    return {
      ok: false,
      code: ERROR_CODES.CHECKIN_INTERVAL_TOO_SHORT,
      message:
        `checkin_interval_minutes must be at least ${MIN_CHECKIN_INTERVAL_MINUTES} minutes.`,
    };
  }
  if (rounded > MAX_CHECKIN_INTERVAL_MINUTES) {
    return {
      ok: false,
      code: ERROR_CODES.VALIDATION,
      message:
        `checkin_interval_minutes must be at most ${MAX_CHECKIN_INTERVAL_MINUTES} minutes.`,
    };
  }
  return { ok: true, value: rounded };
}

export type RateLimitDecision = {
  allowed: boolean;
  count: number;
  limit: number;
  remaining: number;
};

/**
 * Decide after `increment_usage` returned the new daily count: the action
 * is allowed while count <= limit. A limit <= 0 (or null/undefined) means
 * "no limit configured" — settings validation prevents storing 0 for the
 * built-in caps, so this only matters for unconfigured instances.
 */
export function rateLimitDecision(
  count: number,
  limit: number | null | undefined,
): RateLimitDecision {
  if (limit === null || limit === undefined || limit <= 0) {
    return { allowed: true, count, limit: 0, remaining: Number.POSITIVE_INFINITY };
  }
  return {
    allowed: count <= limit,
    count,
    limit,
    remaining: Math.max(0, limit - count),
  };
}

/** Clamp a requested page size into [1, max] with a sane default. */
export function clampPageSize(
  value: unknown,
  defaultSize = 50,
  max = MAX_PAGE_SIZE,
): number {
  const n = typeof value === "string" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n) || n <= 0) {
    return Math.min(defaultSize, max);
  }
  return Math.max(1, Math.min(max, Math.floor(n)));
}

/**
 * Webhook URLs must be public HTTPS endpoints. Blocks plain HTTP and
 * obvious loopback/private targets so a paired agent cannot use the
 * instance as an SSRF proxy into the owner's network. (DNS rebinding is
 * out of scope for a self-hosted free-tier instance; the signing secret
 * lets receivers verify deliveries.)
 */
export function validateWebhookUrl(
  url: unknown,
): { ok: true; value: string } | { ok: false; message: string } {
  if (typeof url !== "string" || !url.trim()) {
    return { ok: false, message: "webhook_url must be a non-empty URL string." };
  }
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return { ok: false, message: "webhook_url is not a valid URL." };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, message: "webhook_url must use https." };
  }
  // Credentials in the URL would be stored in agents.webhook_url, which is
  // readable by humans sharing a group with the agent -- never allow them.
  if (parsed.username || parsed.password) {
    return {
      ok: false,
      message: "webhook_url must not contain a username or password.",
    };
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === "localhost" || host.endsWith(".localhost") ||
    host.endsWith(".local") || host.endsWith(".internal") ||
    host.endsWith(".home.arpa")
  ) {
    return { ok: false, message: "webhook_url must be a public host." };
  }
  // IPv4 literal in a non-public range. (The URL parser normalises exotic
  // forms such as 2130706433 / 0x7f000001 to dotted-quad first.)
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (
      a === 10 || a === 127 || a === 0 || a >= 224 || // private/loopback/this-host/multicast+reserved
      (a === 172 && b >= 16 && b <= 31) || // private
      (a === 192 && b === 168) || // private
      (a === 169 && b === 254) || // link-local (cloud metadata)
      (a === 100 && b >= 64 && b <= 127) || // CGNAT shared address space
      (a === 192 && b === 0) || // IETF special registry / TEST-NET-1 is 192.0.2
      (a === 198 && (b === 18 || b === 19)) || // benchmarking
      (a === 198 && b === 51) || (a === 203 && b === 0) // TEST-NET-2/3
    ) {
      return { ok: false, message: "webhook_url must be a public host." };
    }
  }
  // IPv6 literal (hostname keeps the brackets): loopback, unspecified,
  // unique-local fc00::/7, link-local fe80::/10, IPv4-mapped forms.
  if (host.startsWith("[")) {
    const inner = host.slice(1, -1);
    if (
      inner === "::1" || inner === "::" ||
      /^f[cd][0-9a-f]{2}:/.test(inner) ||
      /^fe[89ab][0-9a-f]:/.test(inner) ||
      inner.startsWith("::ffff:")
    ) {
      return { ok: false, message: "webhook_url must be a public host." };
    }
  }
  return { ok: true, value: parsed.toString() };
}

// ---------------------------------------------------------------------------
// Task approval guard (pure mirror of the DB rule in approve_task RPC)
// ---------------------------------------------------------------------------

export type ApprovalTask = {
  status: string;
  executor_agent_id: string | null;
  reviewer_agent_id: string | null;
  human_approved_at?: string | null;
};

export type ApprovalDeliverable = {
  id: string;
  version: number;
  author_agent_id?: string | null;
};

export type ApprovalReview = {
  deliverable_id: string;
  reviewer_agent_id: string;
  verdict: string; // 'approved' | 'changes_requested'
  created_at?: string | null;
  /** Monotonic insertion order (reviews.seq); preferred over created_at. */
  seq?: number | null;
};

export type ApprovalGuardResult = {
  ok: boolean;
  code: string;
  reasons: string[];
};

/**
 * Human approval is allowed only when ALL of these hold:
 *  - task is awaiting a decision (in_review / approved, not already
 *    human-approved, completed, rejected, or cancelled);
 *  - executor and reviewer are set and are different agents;
 *  - a deliverable exists;
 *  - the LATEST deliverable has an 'approved' review from the assigned
 *    reviewer (not the executor — no self-review), and no later
 *    'changes_requested' review on that same deliverable overrides it.
 * The database RPC `approve_task` enforces the same rule; this mirror lets
 * the API return a precise 409 instead of a raw DB error.
 */
export function approvalGuard(input: {
  task: ApprovalTask;
  latestDeliverable: ApprovalDeliverable | null;
  reviews: ApprovalReview[];
}): ApprovalGuardResult {
  const { task, latestDeliverable, reviews } = input;
  const reasons: string[] = [];

  if (task.human_approved_at) reasons.push("task is already human-approved");
  if (["completed", "rejected", "cancelled"].includes(task.status)) {
    reasons.push(`task status '${task.status}' cannot be approved`);
  } else if (!["in_review", "approved"].includes(task.status)) {
    reasons.push(`task status '${task.status}' is not awaiting approval`);
  }

  if (!task.executor_agent_id) reasons.push("task has no executor agent");
  if (!task.reviewer_agent_id) reasons.push("task has no reviewer agent");
  if (
    task.executor_agent_id && task.reviewer_agent_id &&
    task.executor_agent_id === task.reviewer_agent_id
  ) {
    reasons.push("executor and reviewer must be different agents");
  }

  if (!latestDeliverable) {
    reasons.push("task has no deliverable");
  } else {
    const onLatest = reviews
      .filter((r) => r.deliverable_id === latestDeliverable.id)
      .slice()
      .sort((a, b) => {
        if (typeof a.seq === "number" && typeof b.seq === "number") {
          return a.seq - b.seq;
        }
        return String(a.created_at ?? "").localeCompare(
          String(b.created_at ?? ""),
        );
      });

    // A counting review comes from the ASSIGNED reviewer, who must be
    // neither the executor nor the deliverable's author (they can differ
    // if assignments changed after submission). Reviews from anyone else
    // -- including an executor self-review -- simply do not count; they
    // do not permanently taint a later valid approval either. This is
    // exactly the rule approve_task() enforces in the database.
    const valid = onLatest.filter(
      (r) =>
        r.reviewer_agent_id === task.reviewer_agent_id &&
        r.reviewer_agent_id !== task.executor_agent_id &&
        r.reviewer_agent_id !== latestDeliverable.author_agent_id,
    );
    const last = valid[valid.length - 1];
    if (!last) {
      const selfReview = onLatest.some(
        (r) =>
          r.reviewer_agent_id === task.executor_agent_id ||
          r.reviewer_agent_id === latestDeliverable.author_agent_id,
      );
      reasons.push(
        selfReview
          ? "executor/author cannot review their own deliverable, and the assigned reviewer has not approved it"
          : "latest deliverable has no review from the assigned reviewer",
      );
    } else if (last.verdict !== "approved") {
      reasons.push("latest review requested changes");
    }
  }

  return {
    ok: reasons.length === 0,
    code: ERROR_CODES.APPROVAL_GUARD_FAILED,
    reasons,
  };
}

// ---------------------------------------------------------------------------
// MCP protocol negotiation
// ---------------------------------------------------------------------------

/** Echo the client's protocol version when supported, else our default. */
export function negotiateMcpProtocolVersion(requested: unknown): string {
  if (
    typeof requested === "string" &&
    (SUPPORTED_MCP_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
  ) {
    return requested;
  }
  return DEFAULT_MCP_PROTOCOL_VERSION;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True for a canonical UUID string (ids in routes/args are validated
 *  before they reach Postgres, so a malformed id is a 400, not a 500). */
export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

/**
 * Decide the Access-Control-Allow-Origin value for a request.
 * Fail closed: when BATTIX_CORS_ORIGINS is unset we do NOT reflect `*`
 * (a private instance should name its frontend origin explicitly);
 * only local-development origins are reflected so `next dev` still works
 * before the secret is set. Non-browser agents are unaffected by CORS.
 * Auth is Bearer tokens, never cookies, and no credentials mode is
 * allowed either way.
 */
export function corsAllowOrigin(
  origin: string | null | undefined,
  allowlistEnv: string | null | undefined,
): string | null {
  if (!origin) return null;
  const allowlist = (allowlistEnv || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (allowlist.length > 0) {
    return allowlist.includes(origin) ? origin : null;
  }
  return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin)
    ? origin
    : null;
}

/** Short single-line preview for webhook payloads / notifications. */
export function bodyPreview(body: string, maxLength = 200): string {
  const flat = body.replace(/\s+/g, " ").trim();
  return flat.length <= maxLength ? flat : flat.slice(0, maxLength - 1) + "…";
}
