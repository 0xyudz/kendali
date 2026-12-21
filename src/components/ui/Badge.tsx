import clsx from "clsx";
import type { ReactNode } from "react";

export type BadgeTone = "positive" | "negative" | "warning" | "neutral" | "dark" | "outline" | "lime";

const TONE_CLASSES: Record<BadgeTone, string> = {
  positive: "bg-primary-pale text-positive-deep",
  negative: "bg-negative-bg text-white",
  warning: "bg-warning text-warning-content",
  neutral: "bg-canvas-soft text-body",
  dark: "bg-ink text-primary",
  outline: "border border-ink bg-canvas text-ink",
  lime: "bg-primary text-ink",
};

interface BadgeProps {
  tone?: BadgeTone;
  children: ReactNode;
  className?: string;
  icon?: ReactNode;
}

export function Badge({ tone = "neutral", children, className, icon }: BadgeProps) {
  return (
    <span
      className={clsx(
        "inline-flex items-center gap-1.5 whitespace-nowrap rounded-pill px-3 py-1 text-sm font-semibold leading-5",
        TONE_CLASSES[tone],
        className,
      )}
    >
      {icon ? <span aria-hidden="true">{icon}</span> : null}
      {children}
    </span>
  );
}
