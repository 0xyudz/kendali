import clsx from "clsx";
import { ExternalLink, Loader2 } from "lucide-react";
import type { ReactNode } from "react";

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={clsx("h-4 w-4 animate-spin", className)} aria-hidden="true" />;
}

interface PageHeaderProps {
  eyebrow?: string;
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
}

export function PageHeader({ eyebrow, title, description, actions }: PageHeaderProps) {
  return (
    <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        {eyebrow ? <p className="eyebrow">{eyebrow}</p> : null}
        <h1 className="mt-2 font-display text-[32px] font-black leading-[1.04] tracking-[-0.03em] text-ink sm:text-[40px]">
          {title}
        </h1>
        {description ? (
          <p className="mt-2 max-w-2xl text-base leading-6 text-body">{description}</p>
        ) : null}
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap items-center gap-3">{actions}</div> : null}
    </div>
  );
}

interface ExplorerLinkProps {
  href: string;
  children: ReactNode;
  className?: string;
}

export function ExplorerLink({ href, children, className }: ExplorerLinkProps) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={clsx(
        "inline-flex items-center gap-1 text-sm font-semibold text-ink underline decoration-ink/30 underline-offset-4 transition-colors hover:decoration-ink",
        className,
      )}
    >
      {children}
      <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
    </a>
  );
}

interface StatProps {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  className?: string;
}

export function Stat({ label, value, hint, className }: StatProps) {
  return (
    <div className={clsx("min-w-0", className)}>
      <p className="text-xs font-semibold uppercase leading-4 tracking-[0.12em] text-body">{label}</p>
      <p className="mt-1.5 break-words font-display text-xl font-semibold leading-7 tracking-[-0.01em] text-ink">
        {value}
      </p>
      {hint ? <p className="mt-0.5 text-xs leading-4 text-body">{hint}</p> : null}
    </div>
  );
}
