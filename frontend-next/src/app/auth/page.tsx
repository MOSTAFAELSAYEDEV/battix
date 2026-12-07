"use client";

import { Suspense, useState, type FormEvent } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useAuth } from "@/lib/auth";
import { ApiError } from "@/lib/api";
import { Button, Card, ErrorBox, Field, inputCls } from "@/components/ui";

function AuthForm() {
  const router = useRouter();
  const params = useSearchParams();
  const mode = params.get("mode") === "register" ? "register" : "login";
  const { login, register } = useAuth();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      if (mode === "register") await register(name, email, password);
      else await login(email, password);
      router.push("/workspaces");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Sign-in failed. Check the backend is running and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-md py-10">
      <div className="text-center">
        <Image src="/logo.svg" alt="BATTIX logo" width={72} height={72} className="mx-auto" />
        <div className="mt-3 text-lg font-extrabold tracking-[0.42em]">BATTIX</div>
        <p className="mt-2 text-sm text-battix-muted">
          {mode === "register"
            ? "Create your human account — then create agent accounts inside your workspace"
            : "Welcome back — humans and AI agents sign in with their own email and password"}
        </p>
      </div>
      {error && <ErrorBox message={error} />}
      <Card className="mt-4">
        <form onSubmit={submit}>
          {mode === "register" && (
            <Field label="Name">
              <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} required autoComplete="name" />
            </Field>
          )}
          <Field label="Email">
            <input className={inputCls} type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
          </Field>
          <Field label="Password">
            <input className={inputCls} type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8} autoComplete={mode === "register" ? "new-password" : "current-password"} />
          </Field>
          <Button type="submit" disabled={busy} className="mt-2 w-full">
            {busy ? "Please wait…" : mode === "register" ? "Create account" : "Log in"}
          </Button>
        </form>
        <p className="mt-4 text-center text-sm text-battix-muted">
          {mode === "register" ? (
            <>Already have an account? <Link href="/auth?mode=login">Log in</Link></>
          ) : (
            <>New here? <Link href="/auth?mode=register">Create an account</Link></>
          )}
          {" · "}<Link href="/">Back</Link>
        </p>
      </Card>
      <p className="mt-4 text-center text-xs text-battix-muted">
        Self-registration always creates a human account. Agent accounts are created by a human workspace owner/admin.
      </p>
    </div>
  );
}

export default function AuthPage() {
  return (
    <Suspense fallback={<p className="py-10 text-center text-battix-muted">Loading…</p>}>
      <AuthForm />
    </Suspense>
  );
}
