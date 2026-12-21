"use client";

import clsx from "clsx";
import {
  Bot,
  ExternalLink,
  Landmark,
  LogOut,
  Menu,
  PieChart,
  ReceiptText,
  Send,
  ShieldCheck,
  Sparkles,
  X,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { CopyButton } from "@/components/ui/CopyButton";
import { apiFetch, errorMessage } from "@/lib/api";
import { shortenAddress } from "@/lib/format";

interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
}

export const APP_NAV_ITEMS: NavItem[] = [
  { href: "/treasury", label: "Treasury", icon: Landmark },
  { href: "/policies", label: "Spending Policies", icon: ShieldCheck },
  { href: "/assistant", label: "AI Payment Assistant", icon: Sparkles },
  { href: "/payments", label: "Payment Executions", icon: Send },
  { href: "/allocation", label: "Revenue Allocation", icon: PieChart },
  { href: "/receipts", label: "Receipts", icon: ReceiptText },
  { href: "/agents", label: "Agent Integration", icon: Bot },
];

function isActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

function Wordmark() {
  return (
    <span className="inline-flex items-baseline gap-1 font-display text-2xl font-black tracking-[-0.04em] text-ink">
      kendali
      <span className="inline-block h-2.5 w-2.5 rounded-full bg-primary" aria-hidden="true" />
    </span>
  );
}

interface AppShellProps {
  address: string;
  network: string;
  explorerBase: string;
  children: ReactNode;
}

export function AppShell({ address, network, explorerBase, children }: AppShellProps) {
  const pathname = usePathname();
  const router = useRouter();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);

  useEffect(() => {
    setDrawerOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!drawerOpen) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setDrawerOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previous;
      document.removeEventListener("keydown", onKey);
    };
  }, [drawerOpen]);

  async function handleSignOut() {
    setSigningOut(true);
    setSignOutError(null);
    try {
      await apiFetch("/api/auth/logout", { method: "POST" });
      router.push("/");
      router.refresh();
    } catch (error) {
      setSignOutError(errorMessage(error));
      setSigningOut(false);
    }
  }

  function renderNav(onNavigate?: () => void) {
    return (
      <nav className="space-y-1" aria-label="Workspace sections">
        {APP_NAV_ITEMS.map((item) => {
          const active = isActive(pathname, item.href);
          const Icon = item.icon;
          return (
            <Link
              key={item.href}
              href={item.href}
              onClick={onNavigate}
              aria-current={active ? "page" : undefined}
              className={clsx(
                "flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold transition-colors",
                active ? "bg-canvas-soft text-ink" : "text-body hover:bg-canvas-soft hover:text-ink",
              )}
            >
              <span
                className={clsx(
                  "flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors",
                  active ? "bg-primary text-ink" : "bg-canvas-soft text-body",
                )}
                aria-hidden="true"
              >
                <Icon className="h-4 w-4" />
              </span>
              <span className="min-w-0 truncate">{item.label}</span>
            </Link>
          );
        })}
      </nav>
    );
  }

  function renderAccount(onNavigate?: () => void) {
    return (
      <div className="space-y-3">
        <div className="rounded-xl bg-canvas-soft p-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-semibold uppercase tracking-[0.12em] text-body">Owner wallet</p>
            <Badge tone={network === "mainnet" ? "dark" : "lime"} className="px-2 py-0.5 text-xs">
              {network}
            </Badge>
          </div>
          <div className="mt-1.5 flex items-center justify-between gap-2">
            <span className="truncate font-mono text-xs text-ink" title={address}>
              {shortenAddress(address, 6, 6)}
            </span>
            <div className="flex items-center gap-1">
              <CopyButton value={address} label="Copy wallet address" className="h-8 w-8" />
              <a
                href={`${explorerBase}/account/${address}`}
                target="_blank"
                rel="noopener noreferrer"
                aria-label="View owner account on Stellar Explorer"
                title="View on Stellar Explorer"
                className="inline-flex h-8 w-8 items-center justify-center rounded-pill bg-canvas text-ink transition-colors hover:bg-primary-pale"
                onClick={onNavigate}
              >
                <ExternalLink className="h-4 w-4" aria-hidden="true" />
              </a>
            </div>
          </div>
        </div>
        {signOutError ? (
          <p className="text-xs font-semibold text-negative-darkest" role="alert">
            {signOutError}
          </p>
        ) : null}
        <Button variant="tertiary" size="sm" className="w-full" onClick={handleSignOut} loading={signingOut}>
          <LogOut className="h-4 w-4" aria-hidden="true" />
          Sign out
        </Button>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-canvas-soft">
      {/* Desktop sidebar */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[288px] flex-col border-r border-ink/10 bg-canvas px-5 py-6 lg:flex">
        <Link href="/treasury" aria-label="Kendali treasury" className="px-2">
          <Wordmark />
        </Link>
        <p className="mt-1 px-2 text-xs leading-4 text-body">Your Money. Your Rules. Your AI.</p>
        <div className="mt-7 flex-1 overflow-y-auto">{renderNav()}</div>
        <div className="mt-6">{renderAccount()}</div>
      </aside>

      {/* Mobile top bar */}
      <header className="sticky top-0 z-30 border-b border-ink/10 bg-canvas/95 backdrop-blur lg:hidden">
        <div className="flex items-center justify-between gap-3 px-4 py-3">
          <Link href="/treasury" aria-label="Kendali treasury">
            <Wordmark />
          </Link>
          <div className="flex items-center gap-2">
            <Badge tone={network === "mainnet" ? "dark" : "lime"} className="px-2.5 py-0.5 text-xs">
              {network}
            </Badge>
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              aria-label="Open navigation menu"
              aria-expanded={drawerOpen}
              className="flex h-11 w-11 items-center justify-center rounded-pill bg-canvas-soft text-ink transition-colors hover:bg-primary-pale"
            >
              <Menu className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>
        </div>
      </header>

      {/* Mobile drawer */}
      {drawerOpen ? (
        <div className="fixed inset-0 z-50 lg:hidden">
          <button
            type="button"
            aria-label="Close navigation menu"
            className="absolute inset-0 cursor-default bg-ink/50 backdrop-blur-[2px]"
            onClick={() => setDrawerOpen(false)}
            tabIndex={-1}
          />
          <div className="relative z-10 flex h-full w-[300px] max-w-[86vw] flex-col bg-canvas px-5 py-5 shadow-float">
            <div className="flex items-center justify-between gap-3">
              <Wordmark />
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label="Close navigation menu"
                className="flex h-10 w-10 items-center justify-center rounded-pill bg-canvas-soft text-ink hover:bg-primary-pale"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>
            <div className="mt-6 flex-1 overflow-y-auto">{renderNav(() => setDrawerOpen(false))}</div>
            <div className="mt-5">{renderAccount(() => setDrawerOpen(false))}</div>
          </div>
        </div>
      ) : null}

      <div className="lg:pl-[288px]">
        <main className="mx-auto w-full max-w-[1160px] px-4 py-6 sm:px-8 sm:py-8 lg:px-10 lg:py-10">
          {children}
        </main>
      </div>
    </div>
  );
}
