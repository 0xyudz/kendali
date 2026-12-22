"use client";

import { Send } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card, CardHeader } from "@/components/ui/Card";
import { Field, Input, Textarea } from "@/components/ui/Field";
import { apiFetch, errorMessage, makeIdempotencyKey } from "@/lib/api";
import type { PaymentDTO, PolicyDTO, PolicyPreviewDTO } from "@/lib/dto";
import { formatAmount, shortenAddress } from "@/lib/format";

interface NewPaymentCardProps {
  /** On-chain policy snapshot, used for the status badge and remaining-today hint. */
  policy: PolicyDTO | null;
  unit: string;
  hasTreasury: boolean;
  /** Cleared when a new submission starts, then set to the outcome message. */
  onNotice: (message: string | null) => void;
  /** Reloads the proposal list after a proposal is created. */
  onRefresh: () => Promise<void>;
}

/**
 * The manual proposal form: check the amount against policy, then create the
 * proposal. The idempotency key is reused until a proposal is accepted, so a
 * double submit returns the existing proposal instead of duplicating it.
 */
export function NewPaymentCard({ policy, unit, hasTreasury, onNotice, onRefresh }: NewPaymentCardProps) {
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

  useEffect(() => {
    setIdempotencyKey(makeIdempotencyKey());
  }, []);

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
    onNotice(null);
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
      onNotice(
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
      await onRefresh();
    } catch (error) {
      setCreateError(errorMessage(error));
    } finally {
      setCreating(false);
    }
  }

  return (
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
                onChange={(event) => {
                  setRecipient(event.target.value);
                  setPreview(null);
                }}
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
                onChange={(event) => {
                  setAmount(event.target.value);
                  setPreview(null);
                }}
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
  );
}
