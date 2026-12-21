import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        primary: "#9fe870",
        "primary-active": "#cdffad",
        "primary-neutral": "#c5edab",
        "primary-pale": "#e2f6d5",
        canvas: "#ffffff",
        "canvas-soft": "#e8ebe6",
        ink: "#0e0f0c",
        "ink-deep": "#163300",
        body: "#454745",
        mute: "#868685",
        positive: "#2ead4b",
        "positive-deep": "#054d28",
        warning: "#ffd11a",
        "warning-deep": "#b86700",
        "warning-content": "#4a3b1c",
        negative: "#d03238",
        "negative-deep": "#a72027",
        "negative-darkest": "#a7000d",
        "negative-bg": "#320707",
        "accent-orange": "#ffc091",
        "accent-cyan": "#38c8ff",
      },
      fontFamily: {
        sans: ["Inter Variable", "Inter", "system-ui", "sans-serif"],
        display: ["Inter Variable", "Inter", "system-ui", "sans-serif"],
      },
      borderRadius: {
        sm: "8px",
        md: "12px",
        lg: "16px",
        xl: "24px",
        pill: "9999px",
      },
      boxShadow: {
        float: "0 18px 50px -20px rgba(14, 15, 12, 0.22)",
        toast: "0 10px 30px -12px rgba(14, 15, 12, 0.28)",
      },
      keyframes: {
        "fade-in": {
          from: { opacity: "0", transform: "translateY(6px)" },
          to: { opacity: "1", transform: "translateY(0)" },
        },
        shimmer: {
          "100%": { transform: "translateX(100%)" },
        },
      },
      animation: {
        "fade-in": "fade-in 180ms ease-out",
        shimmer: "shimmer 1.6s infinite",
      },
    },
  },
  plugins: [],
};

export default config;
