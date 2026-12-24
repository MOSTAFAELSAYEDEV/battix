import { API_BASE, supabase } from "./supabase";
import type {
  ActivityItem, Attachment, DashboardData, Decision, FileItem, Message,
  SearchResults, Task,
} from "./types";

// REST helper for the BATTIX API (Supabase Edge Functions).
// Base = NEXT_PUBLIC_BATTIX_API_URL, e.g.
// https://<project-ref>.supabase.co/functions/v1
// Every call carries the signed-in user's Supabase session JWT.
//
// v2: defensive parsing everywhere. Backend shapes may vary slightly
// (bare object vs envelope, numbers as strings, missing fields) — the
// parsers below normalise and never throw on missing data. API errors
// surface their error code when the API provides one.

export class ApiError extends Error {
  status: number;
  code: string | null;
  constructor(status: number, message: string, code: string | null = null) {
    super(code ? `${message} (${code})` : message);
    this.status = status;
    this.code = code;
  }
}

async function sessionToken(): Promise<string | null> {
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? null;
}

export async function api<T = unknown>(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  if (!API_BASE) {
    throw new ApiError(0, "BATTIX API URL is not configured (NEXT_PUBLIC_BATTIX_API_URL).");
  }
  const token = await sessionToken();
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method: init.method || "GET",
      headers: {
        ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
  } catch {
    throw new ApiError(0, `Cannot reach the BATTIX API at ${API_BASE}. Check the URL and that the Edge Functions are deployed.`);
  }
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try { data = JSON.parse(text); } catch { data = text; }
  }
  if (!res.ok) {
    const obj = asRecord(data);
    const nested = asRecord(obj.error);
    const code =
      str(nested.code) || str(obj.code) || str(obj.error_code) ||
      (typeof obj.error === "string" && /^[a-z0-9_]+$/i.test(obj.error) ? obj.error : null);
    const detail = str(nested.detail) || str(obj.detail);
    const base =
      str(nested.message) ||
      (typeof obj.error === "string" && obj.error !== code ? obj.error : null) ||
      str(obj.message) ||
      (typeof data === "string" && data) ||
      `Request failed (${res.status})`;
    const msg = detail && detail !== base ? `${base} — ${detail}` : base;
    throw new ApiError(res.status, msg, code);
  }
  return data as T;
}

export const apiGet = <T = unknown>(path: string) => api<T>(path);
export const apiPost = <T = unknown>(path: string, body: unknown = {}) =>
  api<T>(path, { method: "POST", body });
export const apiPatch = <T = unknown>(path: string, body: unknown) =>
  api<T>(path, { method: "PATCH", body });
export const apiDelete = <T = unknown>(path: string) =>
  api<T>(path, { method: "DELETE" });

export function errText(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}

// ---------- Defensive primitives ----------

export function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

export function str(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

export function num(v: unknown, fallback = 0): number {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string") {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

function numRecord(v: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, val] of Object.entries(asRecord(v))) {
    if (typeof val === "number" || (typeof val === "string" && val.trim() !== "" && Number.isFinite(Number(val)))) {
      out[k] = num(val);
    }
  }
  return out;
}

/**
 * Endpoints may return a bare array or an envelope like { groups: [...] }.
 * Accept both so the UI works against either shape.
 */
export function unwrapList<T>(data: unknown, ...keys: string[]): T[] {
  if (Array.isArray(data)) return data as T[];
  const obj = asRecord(data);
  for (const k of [...keys, "data", "items", "results"]) {
    if (Array.isArray(obj[k])) return obj[k] as T[];
  }
  return [];
}

/** Accept a bare object or an envelope like { group: {...} }. */
export function unwrapItem<T>(data: unknown, ...keys: string[]): T | null {
  if (!data || typeof data !== "object") return null;
  const obj = data as Record<string, unknown>;
  for (const k of keys) {
    const v = obj[k];
    if (v && typeof v === "object" && !Array.isArray(v)) return v as T;
  }
  return data as T;
}

// ---------- Attachments ----------

export function parseAttachment(raw: unknown): Attachment | null {
  const o = asRecord(raw);
  const path = str(o.path) || str(o.storage_path) || str(o.key);
  if (!path) return null;
  const name =
    str(o.name) || str(o.filename) || str(o.file_name) ||
    path.split("/").filter(Boolean).pop() || "file";
  return {
    path,
    name,
    size: o.size != null ? num(o.size) : null,
    mime: str(o.mime) || str(o.mime_type) || str(o.content_type),
    signed_url: str(o.signed_url) || str(o.signedUrl) || str(o.download_url),
    url: str(o.url),
    bucket: str(o.bucket),
  };
}

export function parseAttachments(raw: unknown): Attachment[] {
  if (!Array.isArray(raw)) return [];
  return raw.map(parseAttachment).filter((a): a is Attachment => !!a);
}

/** Normalise a message's attachments in place (tolerant of shape drift). */
export function normalizeMessage<T extends Message>(m: T): T {
  if (m && typeof m === "object") {
    const atts = parseAttachments((m as Message).attachments);
    if (atts.length > 0) (m as Message).attachments = atts;
    if (typeof m.body !== "string") (m as Message).body = m.body == null ? "" : String(m.body);
  }
  return m;
}

export function isImage(att: Pick<Attachment, "mime" | "name">): boolean {
  if (att.mime) return att.mime.startsWith("image/");
  return /\.(png|jpe?g|gif|webp|avif|svg|bmp)$/i.test(att.name || "");
}

export function fmtBytes(n?: number | null): string {
  if (n == null || !Number.isFinite(n)) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/**
 * Upload one file to a group:
 *   POST /api/v1/groups/:id/attachments/sign-upload {name,size,mime}
 *     -> {path, upload_url, token?, bucket?}
 *   token present -> supabase.storage.from(bucket).uploadToSignedUrl
 *   otherwise     -> PUT bytes to upload_url (XHR, real progress)
 * Returns the attachment descriptor to include in the message body.
 */
export async function uploadAttachment(
  groupId: string,
  file: File,
  onProgress?: (pct: number) => void,
): Promise<Attachment> {
  const mime = file.type || "application/octet-stream";
  const raw = await apiPost(`/api/v1/groups/${groupId}/attachments/sign-upload`, {
    name: file.name,
    size: file.size,
    mime,
  });
  const o = asRecord(unwrapItem(raw, "upload", "attachment", "data"));
  const path = str(o.path) || str(o.storage_path) || str(o.key);
  const uploadUrl = str(o.upload_url) || str(o.uploadUrl) || str(o.signed_url) || str(o.url);
  const token = str(o.token);
  const bucket = str(o.bucket) || "attachments";
  if (!path) throw new ApiError(0, "Upload signing returned no path.");
  onProgress?.(5);

  if (token && supabase) {
    // uploadToSignedUrl has no progress events; report coarse steps.
    onProgress?.(35);
    const storagePath = path.startsWith(`${bucket}/`) ? path.slice(bucket.length + 1) : path;
    const { error } = await supabase.storage
      .from(bucket)
      .uploadToSignedUrl(storagePath, token, file, { contentType: mime });
    if (error) {
      if (!uploadUrl) throw new ApiError(0, `Upload failed: ${error.message}`);
      await putWithProgress(uploadUrl, file, mime, onProgress);
    }
  } else if (uploadUrl) {
    await putWithProgress(uploadUrl, file, mime, onProgress);
  } else {
    throw new ApiError(0, "Upload signing returned neither a token nor an upload URL.");
  }
  onProgress?.(100);
  return { path, name: file.name, size: file.size, mime, bucket };
}

function putWithProgress(
  url: string, file: File, mime: string, onProgress?: (pct: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.setRequestHeader("Content-Type", mime);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else reject(new ApiError(xhr.status, `Upload failed (${xhr.status}).`));
    };
    xhr.onerror = () => reject(new ApiError(0, "Upload failed — network error."));
    xhr.send(file);
  });
}

const downloadCache = new Map<string, string>();

/**
 * Resolve a downloadable URL for an attachment: signed_url if already
 * present, else POST /api/v1/groups/:id/attachments/sign-download.
 */
export async function resolveAttachmentUrl(
  groupId: string | null | undefined,
  att: Attachment,
): Promise<string | null> {
  if (att.signed_url) return att.signed_url;
  if (att.url) return att.url;
  if (!groupId || !att.path) return null;
  const cached = downloadCache.get(att.path);
  if (cached) return cached;
  try {
    const raw = await apiPost(`/api/v1/groups/${groupId}/attachments/sign-download`, {
      path: att.path,
    });
    const o = asRecord(unwrapItem(raw, "download", "data"));
    const url = str(o.url) || str(o.signed_url) || str(o.signedUrl) || str(o.download_url);
    if (url) downloadCache.set(att.path, url);
    return url;
  } catch {
    return null;
  }
}

// ---------- v2 endpoint parsers ----------

export function parseActivity(raw: unknown): ActivityItem[] {
  return unwrapList<Record<string, unknown>>(raw, "activity", "activities", "events")
    .map((o, i) => ({
      id: str(o.id) || `activity-${i}`,
      action: str(o.action) || str(o.type) || str(o.event) || "activity",
      actor: str(o.actor) || str(o.actor_id),
      actor_name: str(o.actor_name) || str(asRecord(o.actor).name) || str(o.sender_name),
      actor_type: str(o.actor_type),
      group_id: str(o.group_id),
      group_name: str(o.group_name),
      created_at: str(o.created_at) || str(o.at) || "",
      details: o.details ?? o.detail ?? o.metadata ?? o.payload ?? null,
    }))
    .filter((a) => a.created_at || a.action);
}

export function parseDashboard(raw: unknown): DashboardData {
  const o = asRecord(unwrapItem(raw, "dashboard", "data"));
  // Exact contract: {counts:{agents_total,agents_online,groups,
  // messages_today,tasks_by_status,decisions}, agents,
  // usage:{limits,today,totals_by_action}, recent_activity}
  const counts = asRecord(o.counts);
  const agentsObj = asRecord(o.agents);
  const tasksObj = asRecord(o.tasks);
  const usageObj = asRecord(o.usage);
  const byStatus = numRecord(
    counts.tasks_by_status ?? tasksObj.by_status ?? tasksObj.byStatus ?? o.tasks_by_status,
  );
  const tasksTotal =
    counts.tasks_total != null ? num(counts.tasks_total)
    : tasksObj.total != null ? num(tasksObj.total)
    : Object.values(byStatus).reduce((a, b) => a + b, 0);
  const limits = { ...numRecord(o.limits), ...numRecord(usageObj.limits) };
  const usage = {
    ...numRecord(usageObj.today),
    ...(Object.keys(asRecord(usageObj.today)).length === 0 ? numRecord(o.usage) : {}),
  };
  return {
    agents: {
      total: num(counts.agents_total ?? agentsObj.total ?? o.agents_total ?? o.total_agents),
      online: num(counts.agents_online ?? agentsObj.online ?? o.agents_online ?? o.online_agents),
    },
    tasks: { total: tasksTotal, by_status: byStatus },
    groups: counts.groups != null ? num(counts.groups)
      : typeof o.groups === "number" || typeof o.groups === "string" ? num(o.groups)
      : Array.isArray(o.groups) ? o.groups.length : num(o.groups_total ?? o.total_groups),
    messages_today: num(counts.messages_today ?? o.messages_today ?? o.messagesToday),
    decisions: num(counts.decisions ?? o.decisions_total),
    usage,
    limits,
    recent_activity: parseActivity(o.recent_activity ?? o.activity ?? []),
  };
}

export function parseFiles(raw: unknown): FileItem[] {
  return unwrapList<Record<string, unknown>>(raw, "files", "attachments")
    .map((o) => {
      const att = parseAttachment(o);
      if (!att) return null;
      return {
        message_id: str(o.message_id),
        group_id: str(o.group_id),
        group_name: str(o.group_name) || str(asRecord(o.group).name),
        path: att.path,
        name: att.name,
        size: att.size,
        mime: att.mime,
        created_at: str(o.created_at),
        signed_url: att.signed_url,
        url: att.url,
        sender_name: str(o.sender_name) || str(asRecord(o.sender).name) || str(o.uploaded_by_name),
      } as FileItem;
    })
    .filter((f): f is FileItem => !!f);
}

export function parseSearch(raw: unknown): SearchResults {
  const o = asRecord(unwrapItem(raw, "results", "data"));
  return {
    messages: unwrapList<Message>(o.messages ?? raw, "messages").map(normalizeMessage),
    tasks: unwrapList<Task>(o.tasks ?? [], "tasks"),
    decisions: unwrapList<Decision>(o.decisions ?? [], "decisions"),
  };
}

/** Total unread across groups/inbox payloads of unknown shape. */
export function parseUnreadTotal(groupsRaw: unknown, inboxRaw?: unknown): number {
  let total = 0;
  for (const g of unwrapList<Record<string, unknown>>(groupsRaw, "groups")) {
    total += num(g.unread_count ?? g.unread ?? asRecord(g.membership).unread_count);
  }
  if (total > 0) return total;
  const inbox = asRecord(inboxRaw);
  const direct = num(inbox.total_unread ?? inbox.unread_count ?? inbox.unread, -1);
  if (direct >= 0) return direct;
  for (const g of unwrapList<Record<string, unknown>>(inboxRaw, "groups", "inbox")) {
    total += num(g.unread_count ?? g.unread);
  }
  return total;
}
