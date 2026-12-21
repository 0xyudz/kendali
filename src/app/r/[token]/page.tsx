import { BadgeCheck, ShieldCheck } from "lucide-react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { CopyButton } from "@/components/ui/CopyButton";
import { ExplorerLink } from "@/components/ui/Misc";
import { formatAmount, formatBpsPercent, formatDateTime, shortenAddress } from "@/lib/format";
import { receiptKindLabel } from "@/lib/status";
import { AppError, clientIpFromHeaderValues } from "@/server/http";
import { enforceRateLimit } from "@/server/rate-limit";
import { getPublicReceipt } from "@/server/services/receipt-service";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Public receipt · Kendali",
  description: "A verifiable Stellar payment receipt shared through Kendali.",
  robots: { index: false, follow: false },
};

function Wordmark() {
  return (
    <span className="inline-flex items-baseline gap-1 font-display text-2xl font-black tracking-[-0.04em] text-ink">
      kendali
      <span className="inline-block h-2.5 w-2.5 rounded-full bg-primary" aria-hidden="true" />
    </span>
  );
}

function isAddressLike(value: string): boolean {
  return /^[GC][A-Z2-7]{55}$/.test(value);
}

export default async function PublicReceiptPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;

  // The public receipt route is unauthenticated, so every hit is rate limited
  // by client address to keep scraping and brute-force attempts off the DB.
  const requestHeaders = await headers();
  try {
    await enforceRateLimit(
      `public-receipt:ip:${clientIpFromHeaderValues(
        requestHeaders.get("x-forwarded-for"),
        requestHeaders.get("x-real-ip"),
      )}`,
      60,
      60_000,
    );
  } catch (error) {
    if (error instanceof AppError && error.code === "RATE_LIMITED") {
      return (
        <div className="min-h-screen bg-canvas-soft">
          <header className="border-b border-ink/10 bg-canvas">
            <div className="mx-auto flex max-w-3xl items-center justify-between gap-4 px-6 py-4">
              <Link href="/" aria-label="Kendali home">
                <Wordmark />
              </Link>
              <Badge tone="outline">Public receipt</Badge>
            </div>
          </header>
          <main className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-6 sm:py-12">
            <Card padding="lg">
              <h1 className="font-display text-2xl font-semibold leading-8 tracking-[-0.02em] text-ink">
                Too many requests
              </h1>
              <p className="mt-2 text-sm leading-5 text-body">
                This receipt link has been opened too many times in a short period. Wait a minute and reload the
                page.
              </p>
            </Card>
          </main>
        </div>
      );
    }
    throw error;
  }

  const receipt = await getPublicReceipt(token);
  if (!receipt) notFound();

  return (
    <div className="min-h-screen bg-canvas-soft">
      <header className="border-b border-ink/10 bg-canvas">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-4 px-6 py-4">
          <Link href="/" aria-label="Kendali home">
            <Wordmark />
          </Link>
          <Badge tone="outline">Public receipt</Badge>
        </div>
      </header>

      <main className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-6 sm:py-12">
        <Card padding="lg">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="outline">{receiptKindLabel(receipt.kind)}</Badge>
            <Badge tone={receipt.status === "CONFIRMED" ? "positive" : "neutral"}>
              {receipt.status === "CONFIRMED" ? "Confirmed on-chain" : receipt.status}
            </Badge>
            {receipt.verifiedAt ? (
              <Badge tone="positive" icon={<BadgeCheck className="h-4 w-4" />}>
                Verified on-chain
              </Badge>
            ) : (
              <Badge tone="neutral">Not independently re-verified yet</Badge>
            )}
          </div>

          <p className="mt-6 text-xs font-semibold uppercase tracking-[0.14em] text-body">Amount</p>
          <p className="mt-1 break-words font-display text-[40px] font-black leading-none tracking-[-0.04em] text-ink">
            {formatAmount(receipt.amountStroops)}
            <span className="ml-2 text-2xl font-semibold tracking-[-0.02em] text-body">{receipt.assetCode}</span>
          </p>

          <div className="mt-6 space-y-4 border-t border-ink/10 pt-5">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.1em] text-body">From</p>
              <div className="mt-1 flex items-start justify-between gap-3">
                <p className={isAddressLike(receipt.sender) ? "break-all font-mono text-xs text-ink" : "break-words text-base font-semibold text-ink"}>
                  {receipt.sender}
                </p>
                {isAddressLike(receipt.sender) ? (
                  <CopyButton value={receipt.sender} label="Copy sender address" className="h-8 w-8" />
                ) : null}
              </div>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.1em] text-body">To</p>
              <div className="mt-1 flex items-start justify-between gap-3">
                <p className={isAddressLike(receipt.recipient) ? "break-all font-mono text-xs text-ink" : "break-words text-base font-semibold text-ink"}>
                  {receipt.recipient}
                </p>
                {isAddressLike(receipt.recipient) ? (
                  <CopyButton value={receipt.recipient} label="Copy recipient address" className="h-8 w-8" />
                ) : null}
              </div>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.1em] text-body">Memo</p>
              <p className="mt-1 break-words text-base font-semibold text-ink">{receipt.memo ?? "—"}</p>
            </div>
          </div>

          {receipt.distributions && receipt.distributions.length > 0 ? (
            <div className="mt-6 border-t border-ink/10 pt-5">
              <h2 className="card-title">Allocation split</h2>
              <div className="mt-3 overflow-x-auto">
                <table className="w-full min-w-[460px] text-left text-sm">
                  <thead>
                    <tr className="border-b border-ink/10 text-xs font-semibold uppercase tracking-[0.1em] text-body">
                      <th className="pb-2 pr-4">Label</th>
                      <th className="pb-2 pr-4">Destination</th>
                      <th className="pb-2 pr-4">Share</th>
                      <th className="pb-2 text-right">Amount ({receipt.assetCode})</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-ink/10">
                    {receipt.distributions.map((share, index) => (
                      <tr key={`${share.destination}-${index}`}>
                        <td className="py-2 pr-4 font-semibold text-ink">{share.label}</td>
                        <td className="py-2 pr-4 font-mono text-xs text-body" title={share.destination}>
                          {shortenAddress(share.destination, 6, 6)}
                        </td>
                        <td className="py-2 pr-4 text-body">{formatBpsPercent(share.bps)}</td>
                        <td className="py-2 text-right font-semibold text-ink">
                          {formatAmount(share.amountStroops)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}

          <div className="mt-6 grid gap-4 border-t border-ink/10 pt-5 sm:grid-cols-2">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.1em] text-body">Ledger</p>
              <p className="mt-1 font-semibold text-ink">{receipt.ledger ?? "—"}</p>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.1em] text-body">Recorded</p>
              <p className="mt-1 font-semibold text-ink">{formatDateTime(receipt.createdAt)}</p>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.1em] text-body">Verified at</p>
              <p className="mt-1 font-semibold text-ink">
                {receipt.verifiedAt ? formatDateTime(receipt.verifiedAt) : "Not yet re-verified"}
              </p>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.1em] text-body">Network</p>
              <p className="mt-1 font-semibold capitalize text-ink">{receipt.network}</p>
            </div>
          </div>

          <div className="mt-6 border-t border-ink/10 pt-5">
            <p className="text-xs font-semibold uppercase tracking-[0.1em] text-body">Transaction hash</p>
            <div className="mt-1 flex items-start justify-between gap-3">
              <p className="break-all font-mono text-xs text-ink">{receipt.txHash}</p>
              <CopyButton value={receipt.txHash} label="Copy transaction hash" className="h-8 w-8" />
            </div>
            <div className="mt-3">
              <ExplorerLink href={receipt.explorerUrl}>Verify on Stellar Explorer</ExplorerLink>
            </div>
          </div>
        </Card>

        <div className="mt-5 flex items-start gap-3 rounded-xl bg-canvas p-5 text-sm leading-5 text-body">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-positive" aria-hidden="true" />
          <p>
            This receipt was published by the treasury owner through Kendali. It shows only public on-chain data —
            verify the transaction independently using the hash above on Stellar Explorer.
          </p>
        </div>
      </main>
    </div>
  );
}
