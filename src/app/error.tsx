"use client";

import Link from "next/link";
import { useEffect } from "react";
import { buttonClasses } from "@/components/ui/Button";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[kendali] page error:", error);
  }, [error]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-canvas-soft px-6 py-16">
      <div className="w-full max-w-md rounded-xl bg-canvas p-8 text-center">
        <p className="eyebrow">Something went wrong</p>
        <h1 className="mt-2 font-display text-[32px] font-black leading-[1.05] tracking-[-0.03em] text-ink">
          This page could not be loaded
        </h1>
        <p className="mt-3 text-base leading-6 text-body">
          The server returned an unexpected error. Try again — if the problem continues, check that the Stellar RPC
          endpoint and database are reachable.
        </p>
        <div className="mt-6 flex flex-col justify-center gap-3 sm:flex-row">
          <button type="button" onClick={reset} className={buttonClasses("primary", "md")}>
            Try again
          </button>
          <Link href="/" className={buttonClasses("tertiary", "md")}>
            Back to home
          </Link>
        </div>
      </div>
    </div>
  );
}
