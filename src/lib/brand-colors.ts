/**
 * Single source of truth for Kendali's brand palette.
 *
 * Tailwind consumes these values to generate utility classes, and the few
 * places that cannot use a class (the browser theme-color meta tag) import them
 * directly, so a palette change is a one-line edit here.
 */
export const BRAND_COLORS = {
  primary: "#9fe870",
  "primary-active": "#cdffad",
  "primary-neutral": "#c5edab",
  "primary-pale": "#e2f6d5",
  canvas: "#ffffff",
  "canvas-soft": "#e8ebe6",
  ink: "#0e0f0c",
  "ink-raised": "#1b1d17",
  "ink-hover": "#1d2018",
  "ink-active": "#2a2e22",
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
} as const;
