"use client";

import { Bot, CheckCircle2, RefreshCw, ShieldCheck, Sparkles, XCircle } from "lucide-react";
import Link from "next/link";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { CopyButton } from "@/components/ui/CopyButton";
import { ExplorerLink } from "@/components/ui/Misc";
import type { PaymentDTO } from "@/lib/dto";
import {
  formatAmount,
  formatDateTime,
  shortenAddress,
  shortenHash,
} from "@/lib/format";
import { paymentStatusTone } from "@/lib/status";

function sourceLabel(payment: PaymentDTO): string {
  if (payment.source === "AI") return "AI proposal";
  if (payment.source === "AGENT") return payment.agentName ? `Agent · ${payment.agentName}` : "Agent";
  return "Owner";
}

function SourceIcon({ source }: { source: PaymentDTO["source"] }) {
  if (source === "AI") return <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />;
  if (source === "AGENT") return <Bot className="h-3.5 w-3.5" aria-hidden="true" />;
  return <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />;
}

/** One payment proposal with its lifecycle state and the actions available now. */
export function PaymentProposalCard({
  payment,
  busy,
  anyBusy,
  onExecute,
  onReconcile,
  onReject,
}: {
  payment: PaymentDTO;
  /** True while this payment's wallet flow is running. */
  busy: boolean;
  /** True while any wallet flow on the page is running. */
  anyBusy: boolean;
  onExecute: (payment: PaymentDTO) => void;
  onReconcile: (payment: PaymentDTO) => void;
  onReject: (payment: PaymentDTO) => void;
}) {
  const actionable = payment.status === "PENDING_APPROVAL" || payment.status === "APPROVED";
  const pending = payment.pendingAction;
  const inFlight = pending?.status === "SUBMITTING" || pending?.status === "SUBMITTED";
  const snapshot = payment.policySnapshot;
  const agentViolations = snapshot?.agentViolations ?? [];
  const actionsDisabled = anyBusy || busy;

  return (
    <li className="rounded-xl border border-ink/10 p-5">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-display text-2xl font-semibold leading-8 tracking-[-0.01em] text-ink">
              {formatAmount(payment.amountStroops)} {payment.assetCode}
            </p>
            <Badge tone={paymentStatusTone(payment.status)}>{payment.status.replace(/_/g, " ")}</Badge>
            <Badge tone="outline" icon={<SourceIcon source={payment.source} />}>
              {sourceLabel(payment)}
            </Badge>
          </div>
          <p className="break-words text-base leading-6 text-ink">{payment.description}</p>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm leading-5 text-body">
            <span>To</span>
            <span className="font-mono text-xs text-ink" title={payment.recipient}>
              {shortenAddress(payment.recipient, 8, 8)}
            </span>
            <CopyButton value={payment.recipient} label="Copy recipient address" className="h-7 w-7" />
            <span>· Created {formatDateTime(payment.createdAt)}</span>
          </div>
          {payment.invoiceReference ? (
            <p className="text-sm leading-5 text-body">
              Invoice reference: <span className="font-semibold text-ink">{payment.invoiceReference}</span>
            </p>
          ) : null}
          {payment.source === "AGENT" && payment.agentName ? (
            <p className="text-sm leading-5 text-body">
              Proposed by agent <span className="font-semibold text-ink">{payment.agentName}</span>
            </p>
          ) : null}
          {snapshot?.requiresOwnerApproval && actionable ? (
            <p className="text-sm leading-5 text-body">
              At or above the approval threshold
              {snapshot.policy
                ? ` (${formatAmount(snapshot.policy.approvalThresholdStroops)} ${payment.assetCode})`
                : ""}{" "}
              — requires your explicit approval.
            </p>
          ) : null}
          {agentViolations.length > 0 && payment.source === "AGENT" ? (
            <ul className="list-disc space-y-1 pl-5 text-sm leading-5 text-warning-deep">
              {agentViolations.map((violation) => (
                <li key={violation.code}>{violation.message}</li>
              ))}
            </ul>
          ) : null}
          {payment.failureReason ? (
            <p className="text-sm leading-5 text-negative-darkest">{payment.failureReason}</p>
          ) : null}
          {pending ? (
            <p className="text-sm leading-5 text-body">
              {inFlight
                ? `Transaction ${pending.hash.slice(0, 12)}… submitted — waiting for ledger confirmation.`
                : pending.preparedBy === "AGENT"
                  ? `Your agent prepared a transaction for this payment and must submit it (expires ${formatDateTime(pending.expiresAt)}).`
                  : `A prepared transaction is waiting for your signature (expires ${formatDateTime(pending.expiresAt)}).`}
            </p>
          ) : null}
          {actionable && payment.expiresAt ? (
            <p className="text-xs leading-4 text-body">Proposal expires {formatDateTime(payment.expiresAt)}.</p>
          ) : null}
          <div className="flex flex-wrap items-center gap-4 pt-1">
            {payment.explorerUrl && payment.txHash ? (
              <ExplorerLink href={payment.explorerUrl}>{shortenHash(payment.txHash)}</ExplorerLink>
            ) : null}
            {payment.receiptId ? (
              <Link href={`/receipts/${payment.receiptId}`} className="link-inline">
                View receipt
              </Link>
            ) : null}
          </div>
        </div>

        {inFlight || pending ? (
          <div className="flex shrink-0 flex-wrap gap-2 lg:flex-col">
            {inFlight ? (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => onReconcile(payment)}
                loading={busy}
                disabled={actionsDisabled}
              >
                {!busy ? <RefreshCw className="h-4 w-4" aria-hidden="true" /> : null}
                Reconcile
              </Button>
            ) : actionable && pending?.preparedBy === "OWNER" ? (
              <Button size="sm" onClick={() => onExecute(payment)} loading={busy} disabled={actionsDisabled}>
                {!busy ? <CheckCircle2 className="h-4 w-4" aria-hidden="true" /> : null}
                Resume signing
              </Button>
            ) : null}
            {actionable ? (
              <Button
                variant="tertiary"
                size="sm"
                onClick={() => onReject(payment)}
                disabled={actionsDisabled || inFlight}
              >
                <XCircle className="h-4 w-4" aria-hidden="true" />
                Reject
              </Button>
            ) : null}
          </div>
        ) : actionable ? (
          <div className="flex shrink-0 flex-wrap gap-2 lg:flex-col">
            <Button size="sm" onClick={() => onExecute(payment)} loading={busy} disabled={actionsDisabled}>
              {!busy ? <CheckCircle2 className="h-4 w-4" aria-hidden="true" /> : null}
              {payment.status === "PENDING_APPROVAL" ? "Approve & pay" : "Pay now"}
            </Button>
            <Button
              variant="tertiary"
              size="sm"
              onClick={() => onReject(payment)}
              disabled={actionsDisabled}
            >
              <XCircle className="h-4 w-4" aria-hidden="true" />
              Reject
            </Button>
          </div>
        ) : null}
      </div>
    </li>
  );
}
