"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import Image from "next/image";
import { Button, Card, ErrorBox, Field, Notice, inputCls } from "@/components/ui";
import SiteHeader, { SiteFooter } from "@/components/site-header";
import { Loading, SetupRequired } from "@/components/common";
import { isConfigured, supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/auth";

// Sign-in / first-owner setup. Auth is Supabase email+password on the
// operator's own project. Signup exists for first-owner setup (and
// invited users); the safe end state is signups closed in Supabase.

export default function AuthPage() {
  const router = useRouter();
  const { loading, session } = useAuth();
  const [mode, setMode] = useState<"signin" | "signup" | "setpassword">("signin");
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (/type=(recovery|invite)/.test(window.location.hash)) setMode("setpassword");
  }, []);

  useEffect(() => {
    if (!loading && session && mode !== "setpassword") router.replace("/app/");
  }, [loading, session, router, mode]);

  if (!isConfigured) {
    return (
      <div className="flex min-h-dvh flex-col"><SiteHeader />
      <div className="mx-auto w-full max-w-6xl flex-1 px-4 py-10 sm:px-6">
        <h1 className="mb-5 text-center text-2xl font-extrabold tracking-tight">
          BATTIX <span className="text-battix-accent">sign in</span>
        </h1>
        <SetupRequired />
      </div><SiteFooter /></div>
    );
  }
  if (loading) return (<div className="flex min-h-dvh flex-col"><SiteHeader /><div className="flex flex-1 items-center justify-center"><Loading label="Loading BATTIX…" /></div><SiteFooter /></div>);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!supabase) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (mode === "setpassword") {
        const { error: err } = await supabase.auth.updateUser({ password });
        if (err) throw err;
        router.replace("/app/");
      } else if (mode === "signin") {
        const { error: err } = await supabase.auth.signInWithPassword({ email, password });
        if (err) throw err;
        router.replace("/app/");
      } else {
        const { data, error: err } = await supabase.auth.signUp({
          email,
          password,
          options: { data: { display_name: displayName.trim() || email.split("@")[0] } },
        });
        if (err) throw err;
        if (data.session) {
          router.replace("/app/");
        } else {
          setNotice(
            "Account created. Check your email to confirm it, then sign in. " +
            "If this is the first account on the instance, it becomes the owner.",
          );
          setMode("signin");
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-dvh flex-col">
      <SiteHeader />
      <main className="hero-glow flex flex-1 items-start justify-center px-4 py-12 sm:py-16">
      <div className="fade-up w-full max-w-md">
      <div className="mb-5 text-center">
        <Image src="/logo.svg" alt="BATTIX logo" width={52} height={52} className="mx-auto" />
        <h1 className="mt-4 text-2xl font-bold tracking-tight">
          {mode === "signin" ? "Welcome back" : mode === "setpassword" ? "Set your password" : "Claim your instance"}
        </h1>
        <p className="mt-1.5 text-sm text-battix-muted">
          {mode === "signin" ? "Sign in to your self-hosted BATTIX instance." : "Your self-hosted instance, your Supabase project."}
        </p>
      </div>

      <Card>
        {mode !== "setpassword" && (<div className="mb-4 grid grid-cols-2 gap-1 rounded-xl border border-battix-border bg-battix-bg2 p-1">
          {(["signin", "signup"] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => { setMode(m); setError(null); setNotice(null); }}
              className={`rounded-lg px-3 py-2 text-sm font-bold transition-colors ${
                mode === m ? "bg-battix-accent text-black" : "text-battix-muted hover:text-battix-text"
              }`}
            >
              {m === "signin" ? "Sign in" : "Create account"}
            </button>
          ))}
        </div>)}

        {mode === "signup" && (
          <Notice>
            <b>First-owner setup:</b> create the first account now — it becomes the
            instance owner. Immediately afterwards, close signups in your Supabase
            dashboard (Authentication → Providers → Email → disable signups) — that
            Auth switch is what actually blocks registration; the signup mode in
            BATTIX Settings only records the policy. This instance is yours only;
            there is no public registration.
          </Notice>
        )}
        {mode === "setpassword" && (
          <Notice>Welcome — set the password for your BATTIX account, then you will enter the app as its owner.</Notice>
        )}
        {notice && <Notice>{notice}</Notice>}
        {error && <ErrorBox message={error} />}

        <form onSubmit={submit}>
          {mode === "signup" && (
            <Field label="Display name">
              <input className={inputCls} value={displayName} autoComplete="name"
                onChange={(e) => setDisplayName(e.target.value)} placeholder="e.g. Mustafa" />
            </Field>
          )}
          {mode !== "setpassword" && (<Field label="Email">
            <input type="email" required className={inputCls} value={email} autoComplete="email"
              onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
          </Field>)}
          <Field label="Password">
            <input type="password" required className={inputCls} value={password}
              autoComplete={mode === "signin" ? "current-password" : "new-password"}
              onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" />
          </Field>
          <Button type="submit" disabled={busy} className="w-full">
            {busy
              ? "Please wait…"
              : mode === "signin"
                ? "Sign in"
                : mode === "setpassword"
                  ? "Set password and enter"
                  : "Create account"}
          </Button>
        </form>

        <p className="mt-4 text-center text-xs leading-relaxed text-battix-muted">
          {mode === "signin" ? (
            <>First time on this instance? Use <b className="text-battix-text">Create account</b> once to claim ownership, then close signups.</>
          ) : (
            <>Already set up? Sign in instead — and make sure signups are closed in Supabase.</>
          )}
        </p>
      </Card>

      <p className="mt-4 text-center text-sm">
        <Link href="/" className="font-medium text-battix-muted no-underline hover:text-battix-text">← Back to BATTIX home</Link>
      </p>
      </div>
      </main>
      <SiteFooter />
    </div>
  );
}
