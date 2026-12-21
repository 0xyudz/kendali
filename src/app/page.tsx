import {
  ArrowRight,
  Bot,
  FileCheck2,
  Landmark,
  PieChart,
  ReceiptText,
  Send,
  ShieldCheck,
  Sparkles,
  TriangleAlert,
} from "lucide-react";
import Link from "next/link";
import { ConnectPanel } from "@/components/feature/ConnectPanel";
import { buttonClasses } from "@/components/ui/Button";
import type { PublicConfigDTO } from "@/lib/dto";
import { getSession } from "@/server/auth";
import { ConfigError, getPublicConfig } from "@/server/config";

export const dynamic = "force-dynamic";

function Wordmark() {
  return (
    <span className="inline-flex items-baseline gap-1 font-display text-2xl font-black tracking-[-0.04em] text-ink">
      kendali
      <span className="inline-block h-2.5 w-2.5 rounded-full bg-primary" aria-hidden="true" />
    </span>
  );
}

const FEATURES = [
  {
    icon: ShieldCheck,
    title: "Policies enforced on-chain",
    body: "Per-transaction limits, daily caps, UTC spending windows, allowed recipients, and approval thresholds live in your Soroban treasury contract. Every payment is checked by the contract itself.",
    tone: "sage" as const,
  },
  {
    icon: Sparkles,
    title: "AI that proposes, never pays",
    body: "Drop in an invoice and the assistant extracts vendor, amount, and payment details. Output is treated as untrusted: you review every field and approve before anything is signed.",
    tone: "white" as const,
  },
  {
    icon: Bot,
    title: "Agents with real mandates",
    body: "Give an agent its own Stellar account, per-transaction and daily limits, and a can-execute flag. Agents pay only below your approval threshold — anything larger waits for you.",
    tone: "green" as const,
  },
];

const SECTIONS = [
  {
    icon: Landmark,
    title: "Treasury",
    body: "Deploy a dedicated Soroban treasury owned by your wallet. Deposit, withdraw, pause payments, and track every confirmed movement.",
  },
  {
    icon: ShieldCheck,
    title: "Spending Policies",
    body: "Edit limits, hours, recipients, and the approval threshold. Each change is a wallet-signed contract call with a versioned history.",
  },
  {
    icon: Sparkles,
    title: "AI Payment Assistant",
    body: "Extract structured invoice data from text, images, or PDFs, then turn it into a payment proposal that always needs your approval.",
  },
  {
    icon: Send,
    title: "Payment Executions",
    body: "Review proposals from you, the assistant, or an agent. Pay directly or approve, with live policy checks before signing.",
  },
  {
    icon: PieChart,
    title: "Revenue Allocation",
    body: "Split treasury funds across destinations by basis points. The contract computes the exact largest-remainder split and moves the total in one transaction.",
  },
  {
    icon: ReceiptText,
    title: "Receipts",
    body: "Every confirmed deposit, withdrawal, payment, and allocation produces a verifiable receipt with a real Explorer link and optional public share link.",
  },
  {
    icon: Bot,
    title: "Agent Integration",
    body: "Register agent accounts, activate or revoke them on-chain, and hand your agent an API key for proposing and executing payments within its mandate.",
  },
];

export default async function LandingPage() {
  let config: PublicConfigDTO | null = null;
  let configIssues: string[] = [];
  try {
    config = getPublicConfig();
  } catch (error) {
    if (error instanceof ConfigError) {
      configIssues = error.issues;
    } else {
      throw error;
    }
  }

  const session = await getSession();

  return (
    <div className="min-h-screen bg-canvas-soft">
      <header className="sticky top-0 z-40 border-b border-ink/10 bg-canvas/95 backdrop-blur">
        <div className="mx-auto flex max-w-[1200px] items-center justify-between gap-4 px-6 py-3">
          <Link href="/" aria-label="Kendali home">
            <Wordmark />
          </Link>
          <nav className="hidden items-center gap-6 md:flex" aria-label="Primary">
            <a href="#how-it-works" className="text-sm font-semibold text-ink hover:underline hover:underline-offset-4">
              How it works
            </a>
            <a href="#onchain" className="text-sm font-semibold text-ink hover:underline hover:underline-offset-4">
              On-chain rules
            </a>
            <a href="#modules" className="text-sm font-semibold text-ink hover:underline hover:underline-offset-4">
              Modules
            </a>
          </nav>
          <a href="#connect" className={buttonClasses("primary", "sm")}>
            {session ? "Open app" : "Get started"}
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </a>
        </div>
      </header>

      <main>
        <section className="bg-canvas-soft">
          <div className="mx-auto grid max-w-[1200px] items-center gap-10 px-6 py-12 lg:grid-cols-[1.15fr_0.85fr] lg:gap-14 lg:py-20">
            <div>
              <p className="eyebrow">Policy-controlled treasury execution on Stellar</p>
              <h1 className="display-hero mt-4 text-[44px] leading-[0.98] sm:text-[64px] lg:text-[76px]">
                Your Money.
                <br />
                Your Rules.
                <br />
                <span className="relative inline-block">
                  Your AI.
                  <span
                    className="absolute -bottom-1 left-0 -z-0 h-3 w-full rounded-pill bg-primary sm:h-4"
                    aria-hidden="true"
                  />
                </span>
              </h1>
              <p className="mt-6 max-w-xl text-lg leading-7 text-body sm:text-xl sm:leading-[30px]">
                Kendali puts your spending policy on-chain, lets AI prepare invoices for your review,
                and gives agents a mandate they cannot exceed — with every payment settled on Stellar.
              </p>
              <div className="mt-8 flex flex-wrap items-center gap-3">
                <a href="#connect" className={buttonClasses("primary")}>
                  {session ? "Open your workspace" : "Connect Stellar wallet"}
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </a>
                <a href="#how-it-works" className={buttonClasses("tertiary")}>
                  See how it works
                </a>
              </div>
              <dl className="mt-10 grid max-w-lg grid-cols-3 gap-4">
                <div>
                  <dt className="text-xs font-semibold uppercase tracking-[0.12em] text-body">Network</dt>
                  <dd className="mt-1 text-base font-semibold text-ink">{config?.network ?? "Not configured"}</dd>
                </div>
                <div>
                  <dt className="text-xs font-semibold uppercase tracking-[0.12em] text-body">Assets</dt>
                  <dd className="mt-1 text-base font-semibold text-ink">
                    {config ? config.assets.map((asset) => asset.code).join(" · ") : "—"}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-semibold uppercase tracking-[0.12em] text-body">Enforcement</dt>
                  <dd className="mt-1 text-base font-semibold text-ink">Soroban contracts</dd>
                </div>
              </dl>
            </div>

            <div id="connect" className="scroll-mt-24">
              {config ? (
                <ConnectPanel config={config} initialAddress={session?.address ?? null} />
              ) : (
                <div className="rounded-xl border border-ink bg-canvas p-6">
                  <div className="flex items-center gap-3">
                    <span className="flex h-11 w-11 items-center justify-center rounded-full bg-warning text-warning-content" aria-hidden="true">
                      <TriangleAlert className="h-5 w-5" />
                    </span>
                    <div>
                      <p className="text-base font-semibold leading-6 text-ink">Server configuration required</p>
                      <p className="text-sm leading-5 text-body">Kendali fails loudly instead of guessing.</p>
                    </div>
                  </div>
                  <p className="mt-4 text-sm leading-5 text-body">
                    The server is missing required environment variables. Copy <code className="rounded bg-canvas-soft px-1.5 py-0.5 font-mono text-xs">.env.example</code> to{" "}
                    <code className="rounded bg-canvas-soft px-1.5 py-0.5 font-mono text-xs">.env.local</code>, run{" "}
                    <code className="rounded bg-canvas-soft px-1.5 py-0.5 font-mono text-xs">npm run chain:setup</code>, and restart.
                  </p>
                  <ul className="mt-4 space-y-2">
                    {configIssues.map((issue) => (
                      <li key={issue} className="rounded-lg bg-canvas-soft px-3 py-2 font-mono text-xs leading-5 text-ink">
                        {issue}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </div>
        </section>

        <section id="how-it-works" className="scroll-mt-20 bg-canvas">
          <div className="mx-auto max-w-[1200px] px-6 py-12 lg:py-16">
            <p className="eyebrow">How it works</p>
            <h2 className="mt-3 max-w-2xl font-display text-[32px] font-black leading-[1.05] tracking-[-0.03em] text-ink sm:text-[40px]">
              Propose. Check. Sign. Settle.
            </h2>
            <div className="mt-8 grid gap-5 md:grid-cols-3">
              {FEATURES.map((feature) => (
                <article
                  key={feature.title}
                  className={
                    feature.tone === "sage"
                      ? "rounded-xl bg-canvas-soft p-6"
                      : feature.tone === "green"
                        ? "rounded-xl bg-primary-pale p-6"
                        : "rounded-xl bg-canvas-soft p-6 md:bg-canvas"
                  }
                >
                  <span className="flex h-12 w-12 items-center justify-center rounded-full bg-canvas text-ink" aria-hidden="true">
                    <feature.icon className="h-5 w-5" />
                  </span>
                  <h3 className="mt-5 font-display text-2xl font-semibold leading-8 tracking-[-0.02em] text-ink">
                    {feature.title}
                  </h3>
                  <p className="mt-2 text-base leading-6 text-body">{feature.body}</p>
                </article>
              ))}
            </div>

            <ol className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {[
                { step: "01", title: "Deploy your treasury", body: "Pick USDC or XLM and set your first policy. The factory deploys a treasury contract owned by your wallet." },
                { step: "02", title: "Fund and configure", body: "Deposit into the treasury, tune limits and approval thresholds, and add agents if you use them." },
                { step: "03", title: "Review proposals", body: "Create payments yourself, from an extracted invoice, or from an agent. Each proposal records its policy check." },
                { step: "04", title: "Sign and settle", body: "Your wallet signs the prepared contract call. The contract enforces the rules and Kendali records a receipt." },
              ].map((item) => (
                <li key={item.step} className="rounded-xl border border-ink/10 bg-canvas p-5">
                  <span className="inline-flex rounded-pill bg-primary-pale px-3 py-1 text-xs font-semibold text-positive-deep">
                    Step {item.step}
                  </span>
                  <h3 className="mt-3 text-base font-semibold leading-6 text-ink">{item.title}</h3>
                  <p className="mt-1.5 text-sm leading-5 text-body">{item.body}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section id="onchain" className="scroll-mt-20 bg-canvas pb-12 lg:pb-16">
          <div className="mx-auto max-w-[1200px] px-6">
            <div className="grid gap-8 rounded-xl bg-ink p-6 text-canvas-soft sm:p-10 lg:grid-cols-[0.9fr_1.1fr] lg:items-center">
              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.14em] text-primary">On-chain enforcement</p>
                <h2 className="mt-3 font-display text-[32px] font-black leading-[1.05] tracking-[-0.03em] text-primary sm:text-[40px]">
                  The rules live in the contract, not in a settings page.
                </h2>
                <p className="mt-4 text-base leading-6 text-canvas-soft/85">
                  Kendali&apos;s frontend previews policy outcomes so you are never surprised, but the
                  Soroban treasury contract is the source of truth. Even a compromised app or an
                  over-eager agent cannot move funds outside the rules you signed.
                </p>
              </div>
              <ul className="grid gap-3 sm:grid-cols-2">
                {[
                  "Per-transaction and daily limits, reset at UTC midnight",
                  "Allowed UTC spending windows, including overnight",
                  "Optional allow-list of recipients",
                  "Owner-only payments at or above the approval threshold",
                  "Agent mandates checked independently from the owner",
                  "Replay protection for every payment and allocation reference",
                ].map((item) => (
                  <li key={item} className="flex items-start gap-2.5 rounded-lg bg-[#1b1d17] p-4 text-sm leading-5">
                    <FileCheck2 className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>

        <section id="modules" className="scroll-mt-20 bg-canvas pb-14 lg:pb-20">
          <div className="mx-auto max-w-[1200px] px-6">
            <p className="eyebrow">Seven modules, one treasury</p>
            <h2 className="mt-3 font-display text-[32px] font-black leading-[1.05] tracking-[-0.03em] text-ink sm:text-[40px]">
              Everything a policy-run treasury needs.
            </h2>
            <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {SECTIONS.map((section) => (
                <article key={section.title} className="rounded-xl bg-canvas-soft p-6">
                  <div className="flex items-center gap-3">
                    <span className="flex h-10 w-10 items-center justify-center rounded-full bg-canvas text-ink" aria-hidden="true">
                      <section.icon className="h-5 w-5" />
                    </span>
                    <h3 className="font-display text-xl font-semibold leading-7 tracking-[-0.01em] text-ink">
                      {section.title}
                    </h3>
                  </div>
                  <p className="mt-3 text-sm leading-5 text-body">{section.body}</p>
                </article>
              ))}
            </div>
          </div>
        </section>
      </main>

      <footer className="bg-ink text-canvas-soft">
        <div className="mx-auto flex max-w-[1200px] flex-col gap-6 px-6 py-12 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="inline-flex items-baseline gap-1 font-display text-2xl font-black tracking-[-0.04em] text-canvas">
              kendali
              <span className="inline-block h-2.5 w-2.5 rounded-full bg-primary" aria-hidden="true" />
            </p>
            <p className="mt-2 max-w-md text-sm leading-5 text-canvas-soft/75">
              Your Money. Your Rules. Your AI. Policy-controlled treasury execution built on Stellar
              and Soroban.
            </p>
          </div>
          <div className="text-sm leading-5 text-canvas-soft/75 sm:text-right">
            <p>{config ? `Network: ${config.network} · Assets: ${config.assets.map((asset) => asset.code).join(", ")}` : "Configuration required"}</p>
            <p className="mt-1">
              x402 and MPP payment rails are not integrated in this build. Balances, transactions,
              and receipts come from the configured Stellar network.
            </p>
          </div>
        </div>
      </footer>
    </div>
  );
}
