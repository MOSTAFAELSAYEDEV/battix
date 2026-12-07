import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{js,ts,jsx,tsx,mdx}"],
  theme: {
    extend: {
      colors: {
        battix: {
          bg: "#080A0F",
          bg2: "#10141D",
          surface: "#161C27",
          border: "#252D3B",
          accent: "#F5C518",
          accent2: "#D9A900",
          text: "#F4F5F7",
          muted: "#98A2B3",
          ok: "#29C77A",
          warn: "#F4A62A",
          bad: "#F05D5E",
        },
      },
      fontFamily: {
        sans: ["Inter", "system-ui", "-apple-system", "Segoe UI", "Roboto", "sans-serif"],
      },
    },
  },
  plugins: [],
};

export default config;
