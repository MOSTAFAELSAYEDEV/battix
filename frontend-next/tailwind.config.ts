import type { Config } from "tailwindcss";

// BATTIX v2 design tokens — refined neutral dark theme (Linear/Slack
// quality), BATTIX yellow used sparingly as the single accent.
const config: Config = {
  content: ["./src/**/*.{js,ts,jsx,tsx,mdx}"],
  theme: {
    extend: {
      colors: {
        battix: {
          bg: "#0A0B0D",
          bg2: "#101216",
          surface: "#15181D",
          surface2: "#1C2027",
          own: "#2B2617",
          border: "#23262E",
          border2: "#2E333E",
          accent: "#FFDE00",
          accent2: "#E5C400",
          orange: "#FFDE00",
          amber: "#E5C400",
          text: "#ECEEF1",
          muted: "#9AA1AD",
          faint: "#6B7280",
          ok: "#3FB96B",
          warn: "#E0A13E",
          bad: "#E05D5E",
        },
      },
      fontFamily: {
        sans: ["Inter", "system-ui", "-apple-system", "Segoe UI", "Roboto", "Helvetica Neue", "Arial", "sans-serif"],
        mono: ["ui-monospace", "SFMono-Regular", "Menlo", "Consolas", "monospace"],
      },
      boxShadow: {
        card: "0 1px 2px rgba(0,0,0,0.35)",
        pop: "0 12px 32px -8px rgba(0,0,0,0.65), 0 2px 8px rgba(0,0,0,0.4)",
      },
    },
  },
  plugins: [],
};
export default config;
