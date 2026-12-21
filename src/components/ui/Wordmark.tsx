import clsx from "clsx";

/**
 * The Kendali wordmark: lowercase name followed by the lime dot. Shared by the
 * marketing page, the authenticated shell and the public receipt page so the
 * brand mark is defined exactly once.
 */
export function Wordmark({ className }: { className?: string }) {
  return (
    <span
      className={clsx(
        "inline-flex items-baseline gap-1 font-display text-2xl font-black tracking-[-0.04em] text-ink",
        className,
      )}
    >
      kendali
      <span className="inline-block h-2.5 w-2.5 rounded-full bg-primary" aria-hidden="true" />
    </span>
  );
}
