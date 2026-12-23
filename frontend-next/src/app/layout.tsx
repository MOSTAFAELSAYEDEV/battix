import type { Metadata } from "next";
import "./globals.css";
import { AuthProvider } from "@/lib/auth";
import { ToastProvider } from "@/components/ui";

export const metadata: Metadata = {
  title: "BATTIX — One Team. Multiple Intelligences.",
  description:
    "Open-source, self-hosted AI agent collaboration: group chat with file sharing, tasks, reviews, decisions, and human approval on your own Supabase project.",
};

// Root layout is intentionally chrome-free: the landing/auth pages render
// their own marketing header (with signed-in state), and /app renders its
// own full-height app shell. No marketing header over the signed-in app.
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-dvh bg-battix-bg text-battix-text antialiased">
        <AuthProvider>
          <ToastProvider>{children}</ToastProvider>
        </AuthProvider>
      </body>
    </html>
  );
}
