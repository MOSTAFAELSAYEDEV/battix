"use client";

import {
  createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode,
} from "react";
import type { Session, User } from "@supabase/supabase-js";
import { supabase } from "./supabase";
import { apiGet, unwrapItem } from "./api";
import type { Profile } from "./types";

// Auth = Supabase Auth (email/password) on the operator's own project.
// The BATTIX profile (display name + owner/admin/member role) comes from
// GET /api/v1/whoami, falling back to the profiles table (RLS: own row).
// The first user to sign up becomes owner (enforced server-side).

interface AuthState {
  loading: boolean;
  session: Session | null;
  user: User | null;
  profile: Profile | null;
  profileError: string | null;
  isOwner: boolean;
  isAdmin: boolean; // owner or admin
  refreshProfile: () => Promise<void>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

/** Turn an email-local-part-ish name ("mustafaelsayedus", "john.doe2")
 * into a presentable label. Real names (spaces / Arabic) pass through. */
export function prettifyDisplayName(raw: string | null | undefined): string {
  const name = (raw || "").trim();
  if (!name) return "Member";
  if (/\s/.test(name) || /[\u0600-\u06FF]/.test(name)) return name;
  const cleaned = name
    .replace(/@.*$/, "")
    .replace(/\d+$/, "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .split(/[._-]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
  return cleaned || name;
}

function parseProfile(data: unknown, user: User): Profile | null {
  const raw = unwrapItem<Record<string, unknown>>(data, "profile", "me", "user");
  if (!raw) return null;
  const role = typeof raw.role === "string" ? raw.role : null;
  if (!role) return null;
  return {
    id: typeof raw.id === "string" ? raw.id : user.id,
    display_name:
      prettifyDisplayName(
        (typeof raw.display_name === "string" && raw.display_name) ||
        (typeof raw.name === "string" && raw.name) ||
        user.email?.split("@")[0] ||
        "Member",
      ),
    role: role as Profile["role"],
    email: (typeof raw.email === "string" && raw.email) || user.email || null,
  };
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [loading, setLoading] = useState(true);
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);
  const profileForRef = useRef<string | null>(null);

  const loadProfile = useCallback(async (user: User) => {
    profileForRef.current = user.id;
    try {
      const data = await apiGet("/api/v1/whoami");
      const p = parseProfile(data, user);
      if (p) { setProfile(p); setProfileError(null); return; }
      throw new Error("whoami returned no profile");
    } catch (whoamiErr) {
      // Fallback: read own profile row directly (RLS allows it).
      try {
        if (!supabase) throw whoamiErr;
        const { data, error } = await supabase
          .from("profiles")
          .select("id, display_name, role")
          .eq("id", user.id)
          .single();
        if (error || !data) throw error || new Error("No profile row yet");
        setProfile({ ...data, display_name: prettifyDisplayName(data.display_name), email: user.email ?? null } as Profile);
        setProfileError(null);
      } catch {
        setProfile(null);
        setProfileError(
          "Signed in, but your BATTIX profile could not be loaded. " +
          "The API may not be deployed yet, or your profile row has not been created. " +
          "Owner-only controls stay hidden until this resolves.",
        );
      }
    }
  }, []);

  useEffect(() => {
    // Invite / password-recovery email links land on the Site URL with
    // #access_token=...&type=recovery|invite. Send them to /auth/ (hash
    // preserved) so the user can set a password there.
    const hash = window.location.hash;
    if (/type=(recovery|invite)/.test(hash) && !window.location.pathname.startsWith("/auth")) {
      window.location.replace("/auth/" + hash);
      return;
    }
    if (!supabase) { setLoading(false); return; }
    let mounted = true;
    supabase.auth.getSession().then(async ({ data }) => {
      if (!mounted) return;
      setSession(data.session);
      if (data.session?.user) await loadProfile(data.session.user);
      if (mounted) setLoading(false);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((_event, next) => {
      setSession(next);
      if (next?.user) {
        if (profileForRef.current !== next.user.id) void loadProfile(next.user);
      } else {
        profileForRef.current = null;
        setProfile(null);
        setProfileError(null);
      }
      setLoading(false);
    });
    return () => { mounted = false; sub.subscription.unsubscribe(); };
  }, [loadProfile]);

  const refreshProfile = useCallback(async () => {
    if (session?.user) await loadProfile(session.user);
  }, [session, loadProfile]);

  const signOut = useCallback(async () => {
    await supabase?.auth.signOut();
    setSession(null);
    setProfile(null);
    profileForRef.current = null;
  }, []);

  const value: AuthState = {
    loading,
    session,
    user: session?.user ?? null,
    profile,
    profileError,
    isOwner: profile?.role === "owner",
    isAdmin: profile?.role === "owner" || profile?.role === "admin",
    refreshProfile,
    signOut,
  };
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
}
