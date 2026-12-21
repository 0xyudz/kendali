import clsx from "clsx";
import type { HTMLAttributes, ReactNode } from "react";

export type CardTone = "white" | "sage" | "green" | "dark" | "outline";

const TONE_CLASSES: Record<CardTone, string> = {
  white: "bg-canvas text-ink",
  sage: "bg-canvas-soft text-ink",
  green: "bg-primary-pale text-ink",
  dark: "bg-ink text-canvas-soft",
  outline: "border border-ink bg-canvas text-ink",
};

interface CardProps extends HTMLAttributes<HTMLDivElement> {
  tone?: CardTone;
  padding?: "md" | "lg" | "none";
}

export function Card({
  tone = "white",
  padding = "md",
  className,
  children,
  ...rest
}: CardProps) {
  return (
    <div
      className={clsx(
        "rounded-xl",
        TONE_CLASSES[tone],
        padding === "md" && "p-6",
        padding === "lg" && "p-6 sm:p-8",
        className,
      )}
      {...rest}
    >
      {children}
    </div>
  );
}

interface CardHeaderProps {
  title: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  action?: ReactNode;
  tone?: CardTone;
  className?: string;
}

export function CardHeader({
  title,
  description,
  icon,
  action,
  tone = "white",
  className,
}: CardHeaderProps) {
  return (
    <div className={clsx("flex items-start justify-between gap-4", className)}>
      <div className="flex min-w-0 items-start gap-3">
        {icon ? (
          <span
            className={clsx(
              "flex h-11 w-11 shrink-0 items-center justify-center rounded-full",
              tone === "dark" ? "bg-primary text-ink" : "bg-canvas-soft text-ink",
            )}
            aria-hidden="true"
          >
            {icon}
          </span>
        ) : null}
        <div className="min-w-0">
          <h2
            className={clsx(
              "card-title",
              tone === "dark" && "text-primary",
            )}
          >
            {title}
          </h2>
          {description ? (
            <p
              className={clsx(
                "mt-1 text-sm leading-5",
                tone === "dark" ? "text-canvas-soft/80" : "text-body",
              )}
            >
              {description}
            </p>
          ) : null}
        </div>
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}
