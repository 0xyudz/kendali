import clsx from "clsx";
import { Loader2 } from "lucide-react";
import type { ButtonHTMLAttributes, ReactNode } from "react";

export type ButtonVariant = "primary" | "secondary" | "tertiary" | "danger" | "dark";
export type ButtonSize = "md" | "sm";

export function buttonClasses(
  variant: ButtonVariant = "primary",
  size: ButtonSize = "md",
  className?: string,
): string {
  return clsx(
    "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-xl font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50",
    size === "md" ? "min-h-12 px-6 py-3 text-base leading-6" : "min-h-10 px-4 py-2 text-sm leading-5",
    variant === "primary" && "bg-primary text-ink hover:bg-primary-active active:bg-primary-neutral",
    variant === "secondary" &&
      "bg-canvas-soft text-ink hover:bg-primary-pale active:bg-primary-neutral",
    variant === "tertiary" && "border border-ink bg-canvas text-ink hover:bg-canvas-soft",
    variant === "danger" && "bg-negative-bg text-white hover:bg-negative-deep active:bg-negative-darkest",
    variant === "dark" && "bg-ink text-primary hover:bg-ink-hover active:bg-ink-active",
    className,
  );
}

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  children: ReactNode;
}

export function Button({
  variant = "primary",
  size = "md",
  loading = false,
  disabled,
  className,
  children,
  type = "button",
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      className={buttonClasses(variant, size, className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading ? <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" /> : null}
      {children}
    </button>
  );
}
