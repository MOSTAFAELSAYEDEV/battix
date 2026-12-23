import type { NextConfig } from "next";

// Static export: the self-hosted edition is deployed as plain files
// (e.g. Cloudflare Pages, output directory `out`). No Node server,
// no server-side secrets — all data comes from the operator's own
// Supabase project + BATTIX Edge Functions API from the browser.
const nextConfig: NextConfig = {
  reactStrictMode: true,
  output: "export",
  trailingSlash: true,
  images: { unoptimized: true },
};

export default nextConfig;
