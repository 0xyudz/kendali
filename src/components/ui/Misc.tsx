import clsx from "clsx";
import { ExternalLink } from "lucide-react";
import type { ReactNode } from "react";

interface PageHeaderProps {
  eyebrow?: string;
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
}

/** Display title style shared by page headers and the standalone error/404 pages. */
export const PAGE_TITLE_CLASS =
  "mt-2 font-display text-[32px] font-black leading-[1.04] tracking-[-0.03em] text-ink sm:text-[40px]";

export function PageHeader({ eyebrow, title, description, actions }: PageHeaderProps) {
  return (
    <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        {eyebrow ? <p className="eyebrow">{eyebrow}</p> : null}
        <h1 className={PAGE_TITLE_CLASS}>{title}</h1>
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
      className={clsx("link-inline inline-flex items-center gap-1", className)}
    >
      {children}
      <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
    </a>
  );
}

interface SummaryRowProps {
  label: ReactNode;
  children: ReactNode;
}

/** Label/value row used in the read-only policy summary blocks. */
export function SummaryRow({ label, children }: SummaryRowProps) {
  return (
    <div className="flex items-start justify-between gap-4">
      <span className="text-body">{label}</span>
      <span className="text-right font-semibold text-ink">{children}</span>
    </div>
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
