import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{js,ts,jsx,tsx,mdx}"],
  theme: {
    extend: {
      colors: {
        battix: {
          bg: "#0D0B08",
          bg2: "#14100C",
          surface: "#1B1610",
          border: "#2E271B",
          accent: "#FFDE00",
          accent2: "#FFC400",
          orange: "#FFDE00",
          amber: "#FFC400",
          text: "#F7F3EC",
          muted: "#A99E8B",
          ok: "#22C55E",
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
