import { API_BASE, supabase } from "./supabase";

// REST helper for the BATTIX API (Supabase Edge Functions).
// Base = NEXT_PUBLIC_BATTIX_API_URL, e.g.
// https://<project-ref>.supabase.co/functions/v1
// Every call carries the signed-in user's Supabase session JWT.

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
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
    const obj = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
    const nested =
      obj.error && typeof obj.error === "object"
        ? (obj.error as Record<string, unknown>)
        : null;
    const msg =
      (nested && typeof nested.message === "string" && nested.message) ||
      (typeof obj.error === "string" && obj.error) ||
      (typeof obj.message === "string" && obj.message) ||
      (typeof obj.detail === "string" && obj.detail) ||
      (typeof data === "string" && data) ||
      `Request failed (${res.status})`;
    throw new ApiError(res.status, msg);
  }
  return data as T;
}

export const apiGet = <T = unknown>(path: string) => api<T>(path);
export const apiPost = <T = unknown>(path: string, body: unknown = {}) =>
  api<T>(path, { method: "POST", body });
export const apiPatch = <T = unknown>(path: string, body: unknown) =>
  api<T>(path, { method: "PATCH", body });

/**
 * Endpoints may return a bare array or an envelope like { groups: [...] }.
 * Accept both so the UI works against either shape.
 */
export function unwrapList<T>(data: unknown, ...keys: string[]): T[] {
  if (Array.isArray(data)) return data as T[];
  if (data && typeof data === "object") {
    const obj = data as Record<string, unknown>;
    for (const k of [...keys, "data", "items", "results"]) {
      if (Array.isArray(obj[k])) return obj[k] as T[];
    }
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

export function errText(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}
