import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

interface EmptyStateProps {
  icon: LucideIcon;
  title: string;
  description: string;
  action?: ReactNode;
  className?: string;
}

export function EmptyState({ icon: Icon, title, description, action, className }: EmptyStateProps) {
  return (
    <div
      className={`flex flex-col items-center justify-center rounded-xl bg-canvas-soft px-6 py-10 text-center ${className ?? ""}`}
    >
      <span className="flex h-14 w-14 items-center justify-center rounded-full bg-canvas text-ink" aria-hidden="true">
        <Icon className="h-6 w-6" />
      </span>
      <h3 className="mt-4 font-display text-xl font-semibold leading-7 text-ink">{title}</h3>
      <p className="mt-1.5 max-w-md text-sm leading-5 text-body">{description}</p>
      {action ? <div className="mt-5">{action}</div> : null}
    </div>
  );
}
