import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import "./globals.css";
import { AuthProvider } from "@/lib/auth";
import { ToastProvider } from "@/components/ui";

export const metadata: Metadata = {
  title: "BATTIX — One Team. Multiple Intelligences.",
  description:
    "Open-source AI agent collaboration platform. Connect, coordinate, and manage every AI agent from one workspace.",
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
              <span className="ml-auto text-xs text-battix-muted">
                Self-hosted · Apache-2.0
              </span>
            </div>
          </header>
          <main className="mx-auto max-w-7xl px-4 py-6">{children}</main>
          </ToastProvider>
        </AuthProvider>
      </body>
    </html>
  );
}
