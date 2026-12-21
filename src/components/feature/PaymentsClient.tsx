"use client";

import {
  Bot,
  CheckCircle2,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  XCircle,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { ActionFeedback, useActionFlow } from "@/components/feature/ActionFlow";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button, buttonClasses } from "@/components/ui/Button";
import { Card, CardHeader } from "@/components/ui/Card";
import { CopyButton } from "@/components/ui/CopyButton";
import { EmptyState } from "@/components/ui/EmptyState";
import { Field, Input, Textarea } from "@/components/ui/Field";
import { ExplorerLink, PageHeader } from "@/components/ui/Misc";
import { Modal } from "@/components/ui/Modal";
import { apiFetch, ApiError, errorMessage } from "@/lib/api";
import type {
  ActionResultDTO,
  PaymentDTO,
  PaymentsPageData,
  PolicyPreviewDTO,
  PreparedActionDTO,
} from "@/lib/dto";
import {
  formatAmount,
  formatDateTime,
  shortenAddress,
  shortenHash,
} from "@/lib/format";
import { paymentStatusTone } from "@/lib/status";

function makeIdempotencyKey(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
  } catch {
    // fall through
  }
  return `pay-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

type PaymentFilter = "ALL" | "PENDING_APPROVAL" | "APPROVED" | "SUBMITTED" | "HISTORY";

const FILTERS: Array<{ key: PaymentFilter; label: string }> = [
  { key: "ALL", label: "All" },
  { key: "PENDING_APPROVAL", label: "Needs approval" },
  { key: "APPROVED", label: "Ready to pay" },
  { key: "SUBMITTED", label: "Submitted" },
  { key: "HISTORY", label: "History" },
];

function matchesFilter(payment: PaymentDTO, filter: PaymentFilter): boolean {
  if (filter === "ALL") return true;
  if (filter === "PENDING_APPROVAL") return payment.status === "PENDING_APPROVAL";
  if (filter === "APPROVED") return payment.status === "APPROVED";
  if (filter === "SUBMITTED") return payment.status === "SUBMITTED";
  return !["PENDING_APPROVAL", "APPROVED", "SUBMITTED"].includes(payment.status);
}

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

interface PaymentsClientProps {
  initial: PaymentsPageData;
  address: string;
  assetCode: string | null;
}

export function PaymentsClient({ initial, address, assetCode }: PaymentsClientProps) {
  const [data, setData] = useState<PaymentsPageData>(initial);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [filter, setFilter] = useState<PaymentFilter>("ALL");
  const flow = useActionFlow(address);
  const [activePaymentId, setActivePaymentId] = useState<string | null>(null);

  // New payment form
  const [recipient, setRecipient] = useState("");
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  const [invoiceReference, setInvoiceReference] = useState("");
  const [idempotencyKey, setIdempotencyKey] = useState("");
  const [preview, setPreview] = useState<PolicyPreviewDTO | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Reject modal
  const [rejectTarget, setRejectTarget] = useState<PaymentDTO | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  const [rejecting, setRejecting] = useState(false);
  const [rejectError, setRejectError] = useState<string | null>(null);

  useEffect(() => {
    setIdempotencyKey(makeIdempotencyKey());
  }, []);

  const hasTreasury = Boolean(assetCode);
  const unit = assetCode ?? "USDC";
  const policy = data.policy;

  async function refresh() {
    setRefreshing(true);
    setRefreshError(null);
    try {
      const fresh = await apiFetch<PaymentsPageData>("/api/payments");
      setData(fresh);
    } catch (error) {
      setRefreshError(errorMessage(error));
    } finally {
      setRefreshing(false);
    }
  }

  async function handlePreview() {
    setPreviewError(null);
    setPreview(null);
    setPreviewing(true);
    try {
      const response = await apiFetch<{ preview: PolicyPreviewDTO }>("/api/payments/preview", {
        method: "POST",
        body: { recipient: recipient.trim(), amount: amount.trim() },
      });
      setPreview(response.preview);
    } catch (error) {
      setPreviewError(errorMessage(error));
    } finally {
      setPreviewing(false);
    }
  }

  async function handleCreate() {
    setCreateError(null);
    setNotice(null);
    setCreating(true);
    try {
      const key = idempotencyKey || makeIdempotencyKey();
      const response = await apiFetch<{ payment: PaymentDTO; idempotent: boolean }>("/api/payments", {
        method: "POST",
        body: {
          recipient: recipient.trim(),
          amount: amount.trim(),
          description: description.trim(),
          invoiceReference: invoiceReference.trim() || null,
          idempotencyKey: key,
        },
      });
      const payment = response.payment;
      setNotice(
        response.idempotent
          ? `This request matched an existing proposal (${formatAmount(payment.amountStroops)} ${payment.assetCode} to ${shortenAddress(payment.recipient)}).`
          : payment.status === "APPROVED"
            ? `Proposal created and approved automatically: ${formatAmount(payment.amountStroops)} ${payment.assetCode} to ${shortenAddress(payment.recipient)}. Use "Pay now" to sign and execute it.`
            : `Proposal created: ${formatAmount(payment.amountStroops)} ${payment.assetCode} to ${shortenAddress(payment.recipient)} is pending your approval. Use "Approve & pay" to sign and execute it.`,
      );
      setRecipient("");
      setAmount("");
      setDescription("");
      setInvoiceReference("");
      setPreview(null);
      setIdempotencyKey(makeIdempotencyKey());
      await refresh();
    } catch (error) {
      setCreateError(errorMessage(error));
    } finally {
      setCreating(false);
    }
  }

  async function handleExecute(payment: PaymentDTO) {
    flow.clear();
    setNotice(null);
    setActivePaymentId(payment.id);
    try {
      // Resume an action that was already prepared or submitted instead of
      // preparing a second transaction for the same payment.
      if (payment.pendingAction) {
        const pending = payment.pendingAction;
        if (pending.status === "PREPARED") {
          if (pending.preparedBy === "AGENT") {
            flow.fail(
              "Your agent prepared this transaction and must submit it. Reject the payment if you want to cancel it.",
            );
            return;
          }
          const resumed: PreparedActionDTO = {
            actionId: pending.actionId,
            kind: "PAY",
            hash: pending.hash,
            xdr: pending.xdr,
            expiresAt: pending.expiresAt,
            networkPassphrase: pending.networkPassphrase,
          };
          const resumedResult = await flow.run(resumed);
          if (resumedResult?.status === "CONFIRMED") {
            flow.succeed(
              `Payment of ${formatAmount(payment.amountStroops)} ${payment.assetCode} to ${shortenAddress(payment.recipient)} confirmed on-chain.`,
            );
          }
          return;
        }
        // SUBMITTING / SUBMITTED: reconcile against the network.
        const reconciled = await apiFetch<ActionResultDTO>(`/api/actions/${pending.actionId}`);
        if (reconciled.status === "CONFIRMED") {
          flow.succeed(
            `Payment of ${formatAmount(payment.amountStroops)} ${payment.assetCode} to ${shortenAddress(payment.recipient)} confirmed on-chain.`,
          );
        } else if (reconciled.status === "FAILED" || reconciled.status === "EXPIRED") {
          flow.fail(reconciled.error ?? "The submitted transaction did not succeed.");
        } else {
          setNotice(
            "The submitted transaction is still waiting for ledger confirmation. Check again in a moment.",
          );
        }
        return;
      }

      const action = await apiFetch<PreparedActionDTO>(`/api/payments/${payment.id}/prepare`, {
        method: "POST",
      });
      const result = await flow.run(action);
      if (result?.status === "CONFIRMED") {
        flow.succeed(
          `Payment of ${formatAmount(payment.amountStroops)} ${payment.assetCode} to ${shortenAddress(payment.recipient)} confirmed on-chain.`,
        );
      }
    } catch (error) {
      if (error instanceof ApiError && error.code === "PAYMENT_EXECUTION_PENDING") {
        setNotice(
          "A transaction for this payment has already been submitted and is awaiting ledger confirmation. Refresh in a moment to see the final status.",
        );
      } else if (error instanceof ApiError && error.code === "PAYMENT_ACTION_SETTLED") {
        setNotice(error.message);
      } else {
        flow.fail(errorMessage(error));
      }
    } finally {
      setActivePaymentId(null);
      await refresh();
    }
  }

  async function handleReconcile(payment: PaymentDTO) {
    if (!payment.pendingAction) return;
    flow.clear();
    setNotice(null);
    setActivePaymentId(payment.id);
    try {
      const reconciled = await apiFetch<ActionResultDTO>(
        `/api/actions/${payment.pendingAction.actionId}`,
      );
      if (reconciled.status === "CONFIRMED") {
        setNotice(
          `Payment of ${formatAmount(payment.amountStroops)} ${payment.assetCode} confirmed on-chain.`,
        );
      } else if (reconciled.status === "FAILED" || reconciled.status === "EXPIRED") {
        setNotice(reconciled.error ?? "The submitted transaction did not succeed.");
      } else {
        setNotice("Still waiting for ledger confirmation. Check again in a moment.");
      }
    } catch (error) {
      setRefreshError(errorMessage(error));
    } finally {
      setActivePaymentId(null);
      await refresh();
    }
  }

  function openReject(payment: PaymentDTO) {
    setRejectTarget(payment);
    setRejectReason("");
    setRejectError(null);
  }

  async function handleReject() {
    if (!rejectTarget) return;
    setRejecting(true);
    setRejectError(null);
    try {
      const response = await apiFetch<{ payment: PaymentDTO }>(
        `/api/payments/${rejectTarget.id}/reject`,
        {
          method: "POST",
          body: { reason: rejectReason.trim() || null },
        },
      );
      setNotice(
        `Payment of ${formatAmount(response.payment.amountStroops)} ${response.payment.assetCode} to ${shortenAddress(response.payment.recipient)} was rejected.`,
      );
      setRejectTarget(null);
      await refresh();
    } catch (error) {
      setRejectError(errorMessage(error));
    } finally {
      setRejecting(false);
    }
  }

  const payments = data.payments;
  const visiblePayments = payments.filter((payment) => matchesFilter(payment, filter));
  const counts: Record<PaymentFilter, number> = {
    ALL: payments.length,
    PENDING_APPROVAL: payments.filter((p) => matchesFilter(p, "PENDING_APPROVAL")).length,
    APPROVED: payments.filter((p) => matchesFilter(p, "APPROVED")).length,
    SUBMITTED: payments.filter((p) => matchesFilter(p, "SUBMITTED")).length,
    HISTORY: payments.filter((p) => matchesFilter(p, "HISTORY")).length,
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Payment Executions"
        title="Propose, approve, execute"
        description="Every payment is a proposal checked against your on-chain policy. You sign each execution with your wallet; nothing is sent until the treasury contract accepts it."
        actions={
          <Button variant="tertiary" size="sm" onClick={refresh} loading={refreshing}>
            {!refreshing ? <RefreshCw className="h-4 w-4" aria-hidden="true" /> : null}
            Refresh
          </Button>
        }
      />

      {refreshError ? (
        <Alert tone="error" title="Could not refresh payments">
          {refreshError}
        </Alert>
      ) : null}
      {data.chainError ? (
        <Alert tone="warning" title="On-chain policy state is unavailable">
          {data.chainError} New proposals cannot be evaluated until the network can be reached.
        </Alert>
      ) : null}
      <ActionFeedback progress={flow.progress} error={flow.error} />
      {notice ? (
        <Alert tone="success" title="Payment update">
          {notice}
        </Alert>
      ) : null}

      <Card padding="lg">
        <CardHeader
          icon={<Send className="h-5 w-5" />}
          title="New payment proposal"
          description="Enter the recipient and amount, check the policy outcome, then create the proposal. Amounts below the approval threshold are approved immediately; amounts at or above it need your explicit approval before you sign."
          action={
            policy ? (
              <Badge tone={policy.paused ? "warning" : policy.active ? "positive" : "neutral"}>
                {policy.paused ? "Paused" : policy.active ? "Policy active" : "Policy inactive"}
              </Badge>
            ) : null
          }
        />

        {!hasTreasury ? (
          <div className="mt-5">
            <Alert tone="info" title="No treasury yet">
              Deploy your treasury before creating payment proposals.{" "}
              <Link href="/treasury" className="font-semibold underline underline-offset-4">
                Go to Treasury
              </Link>
            </Alert>
          </div>
        ) : (
          <div className="mt-6 space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label="Recipient address"
                htmlFor="pay-recipient"
                hint="Stellar account (G…) or contract (C…) address."
                className="sm:col-span-2"
              >
                <Input
                  id="pay-recipient"
                  className="font-mono text-sm"
                  placeholder="G…"
                  value={recipient}
                  onChange={(event) => { setRecipient(event.target.value); setPreview(null); }}
                  disabled={creating}
                />
              </Field>
              <Field
                label={`Amount (${unit})`}
                htmlFor="pay-amount"
                hint={
                  policy
                    ? `Remaining today: ${formatAmount(
                        BigInt(policy.dailyLimitStroops) > BigInt(policy.dailySpentStroops)
                          ? (BigInt(policy.dailyLimitStroops) - BigInt(policy.dailySpentStroops)).toString()
                          : "0",
                      )} ${unit}.`
                    : "Up to 7 decimal places."
                }
              >
                <Input
                  id="pay-amount"
                  inputMode="decimal"
                  placeholder="25"
                  value={amount}
                  onChange={(event) => { setAmount(event.target.value); setPreview(null); }}
                  disabled={creating}
                />
              </Field>
              <Field
                label="Invoice reference"
                htmlFor="pay-invoice-ref"
                optional
                hint="For your records; stored with the proposal."
              >
                <Input
                  id="pay-invoice-ref"
                  placeholder="INV-1042"
                  value={invoiceReference}
                  onChange={(event) => setInvoiceReference(event.target.value)}
                  disabled={creating}
                />
              </Field>
              <Field
                label="Description"
                htmlFor="pay-description"
                hint="Recorded on-chain with the payment. Up to 140 bytes."
                className="sm:col-span-2"
              >
                <Textarea
                  id="pay-description"
                  rows={2}
                  placeholder="What is this payment for?"
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                  disabled={creating}
                />
              </Field>
            </div>

            {previewError ? (
              <Alert tone="error" title="Policy check failed">
                {previewError}
              </Alert>
            ) : null}

            {preview ? (
              <div className="rounded-lg bg-canvas-soft p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={preview.allowed ? "positive" : "negative"}>
                    {preview.allowed ? "Allowed by policy" : "Blocked by policy"}
                  </Badge>
                  <Badge tone={preview.requiresOwnerApproval ? "warning" : "neutral"}>
                    {preview.requiresOwnerApproval ? "Owner approval required" : "Below approval threshold"}
                  </Badge>
                </div>
                <p className="mt-3 text-sm leading-5 text-body">
                  Remaining today:{" "}
                  <span className="font-semibold text-ink">
                    {formatAmount(preview.remainingTodayStroops)} {unit}
                  </span>{" "}
                  · Hour UTC: <span className="font-semibold text-ink">{preview.hourUtc}</span>
                </p>
                {preview.violations.length > 0 ? (
                  <ul className="mt-2 list-disc space-y-1 pl-5 text-sm leading-5 text-negative-darkest">
                    {preview.violations.map((violation) => (
                      <li key={violation.code}>{violation.message}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-2 text-sm leading-5 text-body">
                    {preview.requiresOwnerApproval
                      ? "This amount is at or above your approval threshold. The proposal starts as Pending approval, then you approve and sign it."
                      : "This amount is within policy. The proposal is approved automatically, ready for you to sign and execute."}
                  </p>
                )}
              </div>
            ) : null}

            {createError ? (
              <Alert tone="error" title="Could not create proposal">
                {createError}
              </Alert>
            ) : null}

            <div className="flex flex-col-reverse gap-3 border-t border-ink/10 pt-5 sm:flex-row sm:justify-end">
              <Button
                variant="secondary"
                onClick={handlePreview}
                loading={previewing}
                disabled={recipient.trim().length === 0 || amount.trim().length === 0 || creating}
              >
                Check against policy
              </Button>
              <Button
                onClick={handleCreate}
                loading={creating}
                disabled={
                  recipient.trim().length === 0 ||
                  amount.trim().length === 0 ||
                  description.trim().length === 0 ||
                  previewing
                }
              >
                Create payment proposal
              </Button>
            </div>
            <p className="text-xs leading-4 text-body">
              Submitting the same request twice with the same idempotency key returns the existing proposal instead
              of creating a duplicate. Proposals expire 24 hours after creation.
            </p>
          </div>
        )}
      </Card>

      <Card padding="lg">
        <CardHeader
          icon={<CheckCircle2 className="h-5 w-5" />}
          title="Payment proposals"
          description="Approve and sign pending proposals, reject ones you do not want to pay, and track confirmed executions."
        />

        <div className="mt-5 flex flex-wrap gap-2" role="tablist" aria-label="Filter payments">
          {FILTERS.map((item) => (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={filter === item.key}
              onClick={() => setFilter(item.key)}
              className={`rounded-pill px-3.5 py-1.5 text-sm font-semibold transition-colors ${
                filter === item.key
                  ? "bg-ink text-primary"
                  : "bg-canvas-soft text-body hover:bg-primary-pale hover:text-ink"
              }`}
            >
              {item.label} ({counts[item.key]})
            </button>
          ))}
        </div>

        {payments.length === 0 ? (
          <EmptyState
            className="mt-6"
            icon={Send}
            title="No payment proposals yet"
            description="Create a payment proposal above, or use the AI Payment Assistant to turn an invoice into a proposal that you review and approve."
            action={
              <Link href="/assistant" className={buttonClasses("primary", "sm")}>
                Open AI Payment Assistant
              </Link>
            }
          />
        ) : visiblePayments.length === 0 ? (
          <p className="mt-6 text-sm leading-5 text-body">No proposals match this filter.</p>
        ) : (
          <ul className="mt-5 space-y-4">
            {visiblePayments.map((payment) => {
              const actionable = payment.status === "PENDING_APPROVAL" || payment.status === "APPROVED";
              const pending = payment.pendingAction;
              const inFlight = pending?.status === "SUBMITTING" || pending?.status === "SUBMITTED";
              const snapshot = payment.policySnapshot;
              const agentViolations = snapshot?.agentViolations ?? [];
              const busy = flow.busy && activePaymentId === payment.id;
              return (
                <li key={payment.id} className="rounded-xl border border-ink/10 p-5">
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
                          {snapshot.policy ? ` (${formatAmount(snapshot.policy.approvalThresholdStroops)} ${payment.assetCode})` : ""}
                          {" "}— requires your explicit approval.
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
                          <Link
                            href={`/receipts/${payment.receiptId}`}
                            className="text-sm font-semibold text-ink underline decoration-ink/30 underline-offset-4 hover:decoration-ink"
                          >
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
                            onClick={() => handleReconcile(payment)}
                            loading={busy}
                            disabled={flow.busy || rejecting}
                          >
                            {!busy ? <RefreshCw className="h-4 w-4" aria-hidden="true" /> : null}
                            Reconcile
                          </Button>
                        ) : actionable && pending?.preparedBy === "OWNER" ? (
                          <Button
                            size="sm"
                            onClick={() => handleExecute(payment)}
                            loading={busy}
                            disabled={flow.busy || rejecting}
                          >
                            {!busy ? <CheckCircle2 className="h-4 w-4" aria-hidden="true" /> : null}
                            Resume signing
                          </Button>
                        ) : null}
                        {actionable ? (
                          <Button
                            variant="tertiary"
                            size="sm"
                            onClick={() => openReject(payment)}
                            disabled={flow.busy || rejecting || inFlight}
                          >
                            <XCircle className="h-4 w-4" aria-hidden="true" />
                            Reject
                          </Button>
                        ) : null}
                      </div>
                    ) : actionable ? (
                      <div className="flex shrink-0 flex-wrap gap-2 lg:flex-col">
                        <Button
                          size="sm"
                          onClick={() => handleExecute(payment)}
                          loading={busy}
                          disabled={flow.busy || rejecting}
                        >
                          {!busy ? <CheckCircle2 className="h-4 w-4" aria-hidden="true" /> : null}
                          {payment.status === "PENDING_APPROVAL" ? "Approve & pay" : "Pay now"}
                        </Button>
                        <Button
                          variant="tertiary"
                          size="sm"
                          onClick={() => openReject(payment)}
                          disabled={flow.busy || rejecting}
                        >
                          <XCircle className="h-4 w-4" aria-hidden="true" />
                          Reject
                        </Button>
                      </div>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <Modal
        open={rejectTarget !== null}
        onClose={() => { if (!rejecting) setRejectTarget(null); }}
        title="Reject payment proposal"
        description={
          rejectTarget
            ? `Reject ${formatAmount(rejectTarget.amountStroops)} ${rejectTarget.assetCode} to ${shortenAddress(rejectTarget.recipient)}? Any prepared transaction for this proposal is cancelled.`
            : undefined
        }
        footer={
          <>
            <Button variant="tertiary" onClick={() => setRejectTarget(null)} disabled={rejecting}>
              Keep proposal
            </Button>
            <Button variant="danger" onClick={handleReject} loading={rejecting}>
              Reject payment
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Reason" htmlFor="reject-reason" optional hint="Stored on the proposal for your records.">
            <Input
              id="reject-reason"
              placeholder="Duplicate invoice"
              value={rejectReason}
              onChange={(event) => setRejectReason(event.target.value)}
              disabled={rejecting}
              maxLength={300}
            />
          </Field>
          {rejectError ? (
            <Alert tone="error" title="Could not reject payment">
              {rejectError}
            </Alert>
          ) : null}
        </div>
      </Modal>
    </div>
  );
}
