"use client";

import {
  ArrowLeft,
  BadgeCheck,
  ExternalLink,
  Link2,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button, buttonClasses } from "@/components/ui/Button";
import { Card, CardHeader } from "@/components/ui/Card";
import { CopyButton } from "@/components/ui/CopyButton";
import { ExplorerLink, PageHeader } from "@/components/ui/Misc";
import { apiFetch, errorMessage } from "@/lib/api";
import type {
  AllocationShareDTO,
  ReceiptDTO,
  VerifyReceiptResultDTO,
} from "@/lib/dto";
import {
  formatAmount,
  formatBpsPercent,
  formatDateTime,
  shortenAddress,
} from "@/lib/format";
import { receiptKindLabel } from "@/lib/status";

function isAddressLike(value: string): boolean {
  return /^[GC][A-Z2-7]{55}$/.test(value);
}

function distributionsFromMetadata(metadata: Record<string, unknown> | null): AllocationShareDTO[] {
  if (!metadata || metadata.kind !== "ALLOCATION") return [];
  const raw = metadata.distributions;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (item): item is AllocationShareDTO =>
        Boolean(item) &&
        typeof (item as AllocationShareDTO).label === "string" &&
        typeof (item as AllocationShareDTO).destination === "string" &&
        typeof (item as AllocationShareDTO).bps === "number" &&
        typeof (item as AllocationShareDTO).amountStroops === "string",
    )
    .map((item) => ({
      label: item.label,
      destination: item.destination,
      bps: item.bps,
      amountStroops: item.amountStroops,
    }));
}

interface ReceiptDetailClientProps {
  initialReceipt: ReceiptDTO;
}

export function ReceiptDetailClient({ initialReceipt }: ReceiptDetailClientProps) {
  const [receipt, setReceipt] = useState<ReceiptDTO>(initialReceipt);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);

  const [verifying, setVerifying] = useState(false);
  const [verifyResult, setVerifyResult] = useState<VerifyReceiptResultDTO | null>(null);
  const [verifyError, setVerifyError] = useState<string | null>(null);

  const [sharing, setSharing] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);
  const [origin, setOrigin] = useState<string>("");

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  async function refresh() {
    setRefreshing(true);
    setRefreshError(null);
    try {
      const response = await apiFetch<{ receipt: ReceiptDTO }>(`/api/receipts/${receipt.id}`);
      setReceipt(response.receipt);
    } catch (error) {
      setRefreshError(errorMessage(error));
    } finally {
      setRefreshing(false);
    }
  }

  async function handleVerify() {
    setVerifying(true);
    setVerifyError(null);
    setVerifyResult(null);
    try {
      const result = await apiFetch<VerifyReceiptResultDTO>(`/api/receipts/${receipt.id}/verify`, {
        method: "POST",
      });
      setVerifyResult(result);
      await refresh();
    } catch (error) {
      setVerifyError(errorMessage(error));
    } finally {
      setVerifying(false);
    }
  }

  async function handleShare() {
    setSharing(true);
    setShareError(null);
    try {
      const share = await apiFetch<{ shareToken: string; path: string }>(
        `/api/receipts/${receipt.id}/share`,
        { method: "POST" },
      );
      setReceipt((current) => ({ ...current, shareToken: share.shareToken }));
    } catch (error) {
      setShareError(errorMessage(error));
    } finally {
      setSharing(false);
    }
  }

  async function handleUnshare() {
    setSharing(true);
    setShareError(null);
    try {
      await apiFetch<{ revoked: boolean }>(`/api/receipts/${receipt.id}/share`, {
        method: "DELETE",
      });
      setReceipt((current) => ({ ...current, shareToken: null }));
    } catch (error) {
      setShareError(errorMessage(error));
    } finally {
      setSharing(false);
    }
  }

  const distributions = distributionsFromMetadata(receipt.metadata);
  const shareUrl = receipt.shareToken && origin ? `${origin}/r/${receipt.shareToken}` : null;

  return (
    <div className="space-y-6">
      <div>
        <Link
          href="/receipts"
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-body transition-colors hover:text-ink"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          All receipts
        </Link>
      </div>

      <PageHeader
        eyebrow={`Receipt · ${receiptKindLabel(receipt.kind)}`}
        title={`${formatAmount(receipt.amountStroops)} ${receipt.assetCode}`}
        description={`Recorded ${formatDateTime(receipt.createdAt)} on Stellar. Every detail below comes from the confirmed transaction.`}
        actions={
          <Button variant="tertiary" size="sm" onClick={refresh} loading={refreshing}>
            {!refreshing ? <RefreshCw className="h-4 w-4" aria-hidden="true" /> : null}
            Refresh
          </Button>
        }
      />

      {refreshError ? (
        <Alert tone="error" title="Could not refresh receipt">
          {refreshError}
        </Alert>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        <Card padding="lg">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="outline">{receiptKindLabel(receipt.kind)}</Badge>
            <Badge tone={receipt.status === "CONFIRMED" ? "positive" : "neutral"}>
              {receipt.status === "CONFIRMED" ? "Confirmed on-chain" : receipt.status}
            </Badge>
            {receipt.verifiedAt ? (
              <Badge tone="positive" icon={<BadgeCheck className="h-4 w-4" />}>
                Verified
              </Badge>
            ) : (
              <Badge tone="neutral">Not yet verified</Badge>
            )}
          </div>

          <dl className="mt-6 space-y-4 text-sm leading-5">
            <div>
              <dt className="text-xs font-semibold uppercase tracking-[0.1em] text-body">Sender</dt>
              <dd className="mt-1 flex items-start justify-between gap-3">
                <span className={isAddressLike(receipt.sender) ? "break-all font-mono text-xs text-ink" : "break-words font-semibold text-ink"}>
                  {receipt.sender}
                </span>
                {isAddressLike(receipt.sender) ? (
                  <CopyButton value={receipt.sender} label="Copy sender address" className="h-8 w-8" />
                ) : null}
              </dd>
            </div>
            <div>
              <dt className="text-xs font-semibold uppercase tracking-[0.1em] text-body">Recipient</dt>
              <dd className="mt-1 flex items-start justify-between gap-3">
                <span className={isAddressLike(receipt.recipient) ? "break-all font-mono text-xs text-ink" : "break-words font-semibold text-ink"}>
                  {receipt.recipient}
                </span>
                {isAddressLike(receipt.recipient) ? (
                  <CopyButton value={receipt.recipient} label="Copy recipient address" className="h-8 w-8" />
                ) : null}
              </dd>
            </div>
            <div>
              <dt className="text-xs font-semibold uppercase tracking-[0.1em] text-body">Memo</dt>
              <dd className="mt-1 break-words font-semibold text-ink">{receipt.memo ?? "—"}</dd>
            </div>
            <div>
              <dt className="text-xs font-semibold uppercase tracking-[0.1em] text-body">Transaction hash</dt>
              <dd className="mt-1 flex items-start justify-between gap-3">
                <span className="break-all font-mono text-xs text-ink">{receipt.txHash}</span>
                <CopyButton value={receipt.txHash} label="Copy transaction hash" className="h-8 w-8" />
              </dd>
              <dd className="mt-2">
                <ExplorerLink href={receipt.explorerUrl}>View transaction on Stellar Explorer</ExplorerLink>
              </dd>
            </div>
            <div className="grid grid-cols-2 gap-4 border-t border-ink/10 pt-4">
              <div>
                <dt className="text-xs font-semibold uppercase tracking-[0.1em] text-body">Ledger</dt>
                <dd className="mt-1 font-semibold text-ink">{receipt.ledger ?? "—"}</dd>
              </div>
              <div>
                <dt className="text-xs font-semibold uppercase tracking-[0.1em] text-body">Verified at</dt>
                <dd className="mt-1 font-semibold text-ink">{receipt.verifiedAt ? formatDateTime(receipt.verifiedAt) : "Not yet verified"}</dd>
              </div>
            </div>
          </dl>

          {distributions.length > 0 ? (
            <div className="mt-6 border-t border-ink/10 pt-5">
              <h2 className="card-title">Allocation split</h2>
              <div className="mt-3 overflow-x-auto">
                <table className="w-full min-w-[480px] text-left text-sm">
                  <thead>
                    <tr className="border-b border-ink/10 text-xs font-semibold uppercase tracking-[0.1em] text-body">
                      <th className="pb-2 pr-4">Label</th>
                      <th className="pb-2 pr-4">Destination</th>
                      <th className="pb-2 pr-4">Share</th>
                      <th className="pb-2 text-right">Amount ({receipt.assetCode})</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-ink/10">
                    {distributions.map((share, index) => (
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

          {receipt.paymentId ? (
            <div className="mt-6 border-t border-ink/10 pt-5">
              <Link href="/payments" className={buttonClasses("secondary", "sm")}>
                View in Payment Executions
              </Link>
            </div>
          ) : null}
        </Card>

        <div className="space-y-6">
          <Card padding="lg">
            <CardHeader
              icon={<ShieldCheck className="h-5 w-5" />}
              title="On-chain verification"
              description="Re-check this receipt against the Stellar network. Kendali queries Soroban RPC first and falls back to Horizon for older transactions."
            />
            <div className="mt-4">
              {receipt.verifiedAt ? (
                <Alert tone="success" title="Verified on-chain">
                  Confirmed in ledger {receipt.ledger ?? "unknown"} · last checked {formatDateTime(receipt.verifiedAt)}.
                </Alert>
              ) : (
                <Alert tone="info" title="Not verified yet">
                  Run a verification to confirm the transaction hash against the configured Stellar network.
                </Alert>
              )}
            </div>
            {verifyResult ? (
              <Alert
                tone={verifyResult.verified ? "success" : "error"}
                title={verifyResult.verified ? "Verification succeeded" : "Verification failed"}
                className="mt-4"
              >
                <p>{verifyResult.message}</p>
                {verifyResult.source ? (
                  <p className="mt-1">
                    Source: {verifyResult.source === "rpc" ? "Soroban RPC" : "Horizon"}
                    {verifyResult.ledger ? ` · ledger ${verifyResult.ledger}` : ""}
                  </p>
                ) : null}
              </Alert>
            ) : null}
            {verifyError ? (
              <Alert tone="error" title="Verification request failed" className="mt-4">
                {verifyError}
              </Alert>
            ) : null}
            <Button
              variant="secondary"
              className="mt-4 w-full"
              onClick={handleVerify}
              loading={verifying}
            >
              {!verifying ? <ShieldCheck className="h-4 w-4" aria-hidden="true" /> : null}
              Verify against Stellar
            </Button>
          </Card>

          <Card padding="lg">
            <CardHeader
              icon={<Link2 className="h-5 w-5" />}
              title="Public share link"
              description="A read-only page showing the amount, parties, transaction hash and verification state. Internal IDs are never exposed."
            />
            {shareError ? (
              <Alert tone="error" className="mt-4">
                {shareError}
              </Alert>
            ) : null}
            {receipt.shareToken ? (
              <div className="mt-4 space-y-3">
                <div className="flex items-center gap-2 rounded-md bg-canvas-soft p-2">
                  <span className="min-w-0 flex-1 break-all px-2 font-mono text-xs text-ink">
                    {shareUrl ?? `/r/${receipt.shareToken}`}
                  </span>
                  {shareUrl ? <CopyButton value={shareUrl} label="Copy public link" /> : null}
                </div>
                <div className="flex flex-wrap gap-2">
                  <a
                    href={`/r/${receipt.shareToken}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={buttonClasses("secondary", "sm")}
                  >
                    <ExternalLink className="h-4 w-4" aria-hidden="true" />
                    Open public page
                  </a>
                  <Button variant="tertiary" size="sm" onClick={handleUnshare} loading={sharing}>
                    Revoke link
                  </Button>
                </div>
                <p className="text-xs leading-4 text-body">
                  Anyone with this link can view the receipt. Revoking it disables the public page immediately.
                </p>
              </div>
            ) : (
              <div className="mt-4 space-y-3">
                <p className="text-sm leading-5 text-body">
                  This receipt is private to your workspace. Create a share link to let a counterparty or auditor view
                  it without signing in.
                </p>
                <Button onClick={handleShare} loading={sharing} className="w-full">
                  <Link2 className="h-4 w-4" aria-hidden="true" />
                  Create public link
                </Button>
              </div>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
