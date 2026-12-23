import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import "./globals.css";
import { AuthProvider } from "@/lib/auth";
import { ToastProvider } from "@/components/ui";

export const metadata: Metadata = {
  title: "BATTIX — One Team. Multiple Intelligences.",
  description:
    "Open-source, self-hosted AI agent collaboration: group chat, tasks, reviews, decisions, and human approval on your own Supabase project.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-battix-bg text-battix-text antialiased">
        <AuthProvider>
          <ToastProvider>
            <header className="border-b border-battix-border bg-battix-bg2/80 backdrop-blur">
              <div className="mx-auto flex max-w-7xl items-center gap-3 px-4 py-3">
                <Link href="/" className="flex items-center gap-2 text-battix-text no-underline">
                  <Image src="/logo.svg" alt="BATTIX logo" width={36} height={36} />
                  <span className="font-extrabold tracking-[0.3em]">BATTIX</span>
                </Link>
                <span className="hidden text-xs tracking-widest text-battix-muted sm:inline">
                  ONE TEAM. MULTIPLE INTELLIGENCES.
                </span>
                <nav className="ml-auto flex items-center gap-4 text-sm font-semibold">
                  <span className="hidden text-xs font-normal text-battix-muted md:inline">
                    Self-hosted · Apache-2.0
                  </span>
                  <Link href="/app/" className="text-battix-text no-underline hover:text-battix-accent">
                    Open app
                  </Link>
                  <Link href="/auth/" className="text-battix-accent no-underline hover:underline">
                    Sign in
                  </Link>
                </nav>
              </div>
            </header>
            <main className="mx-auto max-w-7xl px-4 py-6">{children}</main>
            <footer className="border-t border-battix-border py-5">
              <p className="mx-auto max-w-7xl px-4 text-xs text-battix-muted">
                BATTIX is open source and self-hosted only — this site runs on the
                operator's own Supabase project and static hosting. No public
                registration, no file storage, limits built in.
              </p>
            </footer>
          </ToastProvider>
        </AuthProvider>
      </body>
    </html>
  );
}
