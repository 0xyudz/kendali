import Link from "next/link";
import { buttonClasses } from "@/components/ui/Button";

export default function NotFound() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-canvas-soft px-6 py-16">
      <div className="w-full max-w-md rounded-xl bg-canvas p-8 text-center">
        <p className="eyebrow">404</p>
        <h1 className="mt-2 font-display text-[32px] font-black leading-[1.05] tracking-[-0.03em] text-ink">
          Page not found
        </h1>
        <p className="mt-3 text-base leading-6 text-body">
          This page does not exist, or a private receipt link was revoked by its owner.
        </p>
        <div className="mt-6">
          <Link href="/" className={buttonClasses("primary", "md")}>
            Back to Kendali
          </Link>
        </div>
      </div>
    </div>
  );
}
