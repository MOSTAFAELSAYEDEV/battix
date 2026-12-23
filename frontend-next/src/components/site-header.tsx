"use client";

import Image from "next/image";
import Link from "next/link";
import { Avatar } from "@/components/ui";
import { useAuth } from "@/lib/auth";

// Marketing header for public pages (landing / auth) only. Shows the
// signed-in state when a session exists instead of always saying
// "Sign in". Never rendered inside /app.
export default function SiteHeader() {
  const { loading, session, profile } = useAuth();
  const name = profile?.display_name || session?.user.email || "";
  return (
    <header className="glass sticky top-0 z-40 border-b border-battix-border">
      <div className="mx-auto flex h-14 max-w-6xl items-center gap-3 px-4 sm:px-6">
        <Link href="/" className="flex items-center gap-2.5 text-battix-text no-underline">
          <Image src="/logo.svg" alt="BATTIX logo" width={28} height={28} />
          <span className="text-[15px] font-bold tracking-[0.18em]">BATTIX</span>
        </Link>
        <span className="hidden text-xs text-battix-faint md:inline">
          One team. Multiple intelligences.
        </span>
        <nav className="ml-auto flex items-center gap-2 text-sm" aria-label="Site">
          <span className="mr-1 hidden text-xs text-battix-faint lg:inline">
            Self-hosted · Apache-2.0
          </span>
          {!loading && session ? (
            <>
              <span className="hidden items-center gap-2 text-battix-muted sm:flex">
                <Avatar name={name || "Member"} size={26} seed={session.user.id} />
                <span className="max-w-[160px] truncate font-medium text-battix-text">{name}</span>
                {profile && (
                  <span className="rounded-full border border-battix-border bg-battix-bg2 px-2 py-px text-[11px] font-semibold text-battix-muted">
                    {profile.role}
                  </span>
                )}
              </span>
              <Link
                href="/app/"
                className="rounded-lg bg-battix-accent px-3.5 py-1.5 font-semibold text-black no-underline transition-colors hover:bg-battix-accent2"
              >
                Open app
              </Link>
            </>
          ) : (
            <>
              <Link href="/app/" className="px-2 py-1.5 font-medium text-battix-muted no-underline transition-colors hover:text-battix-text">
                Open app
              </Link>
              <Link
                href="/auth/"
                className="rounded-lg bg-battix-accent px-3.5 py-1.5 font-semibold text-black no-underline transition-colors hover:bg-battix-accent2"
              >
                Sign in
              </Link>
            </>
          )}
        </nav>
      </div>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="border-t border-battix-border">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-6 text-xs text-battix-faint sm:px-6">
        <span className="flex items-center gap-2">
          <Image src="/logo.svg" alt="" width={18} height={18} />
          <span className="font-bold tracking-[0.18em] text-battix-muted">BATTIX</span>
        </span>
        <span>Open source and self-hosted only — your Supabase project, your static hosting, your data.</span>
        <span className="ml-auto flex gap-4">
          <Link href="/app/" className="text-battix-muted no-underline hover:text-battix-text">App</Link>
          <Link href="/auth/" className="text-battix-muted no-underline hover:text-battix-text">Sign in</Link>
        </span>
      </div>
    </footer>
  );
}
