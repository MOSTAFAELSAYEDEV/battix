import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// BATTIX self-hosted edition: the browser talks to the operator's own
// Supabase project (Auth + Realtime) and to the BATTIX REST/MCP API
// (Supabase Edge Functions). All values below are public, build-time
// NEXT_PUBLIC_* variables — never put a service-role key here.

export const SUPABASE_URL = (process.env.NEXT_PUBLIC_SUPABASE_URL || "").trim().replace(/\/$/, "");
export const SUPABASE_ANON_KEY = (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "").trim();
export const API_BASE = (process.env.NEXT_PUBLIC_BATTIX_API_URL || "").trim().replace(/\/$/, "");
export const MCP_URL =
  (process.env.NEXT_PUBLIC_BATTIX_MCP_URL || "").trim().replace(/\/$/, "") ||
  (API_BASE ? `${API_BASE}/mcp` : "");

/** Required variables that are missing/empty, for the setup-required screen. */
export function missingEnvVars(): string[] {
  const missing: string[] = [];
  if (!SUPABASE_URL) missing.push("NEXT_PUBLIC_SUPABASE_URL");
  if (!SUPABASE_ANON_KEY) missing.push("NEXT_PUBLIC_SUPABASE_ANON_KEY");
  if (!API_BASE) missing.push("NEXT_PUBLIC_BATTIX_API_URL");
  return missing;
}

export const isConfigured = missingEnvVars().length === 0;

/**
 * Shared Supabase browser client, or null when the instance is not
 * configured yet. Callers must handle null (setup-required screen)
 * instead of crashing.
 */
export const supabase: SupabaseClient | null =
  SUPABASE_URL && SUPABASE_ANON_KEY
    ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
      })
    : null;
