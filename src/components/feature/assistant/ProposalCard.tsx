"use client";

import { CheckCircle2, Link2, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button, buttonClasses } from "@/components/ui/Button";
import { Card, CardHeader } from "@/components/ui/Card";
import { Field, Input } from "@/components/ui/Field";
import { apiFetch, errorMessage, makeIdempotencyKey } from "@/lib/api";
import type { InvoiceExtractionDTO, PaymentDTO, PolicyPreviewDTO } from "@/lib/dto";
import { formatAmount, shortenAddress } from "@/lib/format";

const AMOUNT_PATTERN = /^\d+(\.\d{1,7})?$/;

interface ProposalForm {
  recipient: string;
  amount: string;
  description: string;
  invoiceReference: string;
  amountNote: string | null;
}

/**
 * Prefills the editable proposal fields from the extraction. The amount is only
 * copied when the invoice total is already in the treasury asset; otherwise the
 * owner must type it, and the reason is shown as a field hint.
 */
function formFromExtraction(
  extraction: InvoiceExtractionDTO,
  treasuryAssetCode: string | null,
  assetCode: string,
): ProposalForm {
  const vendor = extraction.vendor_name?.trim() || null;
  const invoiceNumber = extraction.invoice_number?.trim() || null;
  const extractedDescription = extraction.payment_description?.trim() || null;
  const fallbackDescription = [vendor ?? "Invoice", invoiceNumber ? `#${invoiceNumber}` : null]
    .filter(Boolean)
    .join(" ");
  const suggestedDescription = (extractedDescription ?? (fallbackDescription || "Invoice payment")).slice(0, 140);

  const total = extraction.total?.trim() ?? "";
  const currency = extraction.currency?.trim().toUpperCase() ?? "";
  const amountMatches =
    Boolean(total) &&
    Boolean(treasuryAssetCode) &&
    currency === (treasuryAssetCode ?? "").toUpperCase() &&
    AMOUNT_PATTERN.test(total);

  let amountNote: string | null = null;
  if (!amountMatches) {
    if (total) {
      amountNote =
        currency && treasuryAssetCode && currency !== treasuryAssetCode.toUpperCase()
          ? `The invoice total is ${total} ${currency}, but this treasury holds ${treasuryAssetCode}. Enter the amount in ${treasuryAssetCode} manually.`
          : `The extracted total "${total}" could not be matched to ${assetCode}. Enter the amount in ${assetCode} manually.`;
    } else {
      amountNote = `No total was extracted. Enter the amount in ${assetCode} manually.`;
    }
  }

  return {
    recipient: extraction.recipient_address?.trim() ?? "",
    amount: amountMatches ? total : "",
    description: suggestedDescription,
    invoiceReference: invoiceNumber ?? "",
    amountNote,
  };
}

interface ProposalCardProps {
  /** The extraction this proposal is derived from; a new one resets the form. */
  extraction: InvoiceExtractionDTO;
  treasuryAssetCode: string | null;
  assetCode: string;
}

/**
 * Step 3: the editable proposal. Extracted values are only a suggestion, so the
 * owner can change every field, check it against the on-chain policy and submit
 * it as a proposal that still needs explicit approval.
 */
export function ProposalCard({ extraction, treasuryAssetCode, assetCode }: ProposalCardProps) {
  const hasTreasury = Boolean(treasuryAssetCode);
  const [form, setForm] = useState<ProposalForm>(() =>
    formFromExtraction(extraction, treasuryAssetCode, assetCode),
  );
  const [idempotencyKey, setIdempotencyKey] = useState("");
  const [previewing, setPreviewing] = useState(false);
  const [preview, setPreview] = useState<PolicyPreviewDTO | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ payment: PaymentDTO; idempotent: boolean } | null>(null);

  useEffect(() => {
    setIdempotencyKey(makeIdempotencyKey());
  }, []);

  // A fresh extraction replaces every field and invalidates prior results.
  useEffect(() => {
    setForm(formFromExtraction(extraction, treasuryAssetCode, assetCode));
    setPreview(null);
    setPreviewError(null);
    setCreated(null);
    setCreateError(null);
  }, [extraction, treasuryAssetCode, assetCode]);

  function updateField(patch: Partial<ProposalForm>) {
    setForm((current) => ({ ...current, ...patch }));
  }

  async function handlePreview() {
    setPreviewError(null);
    setPreview(null);
    setPreviewing(true);
    try {
      const response = await apiFetch<{ preview: PolicyPreviewDTO }>("/api/payments/preview", {
        method: "POST",
        body: { recipient: form.recipient.trim(), amount: form.amount.trim() },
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
    setCreated(null);
    setCreating(true);
    try {
      const key = idempotencyKey || makeIdempotencyKey();
      const response = await apiFetch<{ payment: PaymentDTO; idempotent: boolean }>(
        "/api/assistant/payments",
        {
          method: "POST",
          body: {
            recipient: form.recipient.trim(),
            amount: form.amount.trim(),
            description: form.description.trim(),
            invoiceReference: form.invoiceReference.trim() || null,
            idempotencyKey: key,
          },
        },
      );
      setCreated(response);
      setPreview(null);
      setIdempotencyKey(makeIdempotencyKey());
    } catch (error) {
      setCreateError(errorMessage(error));
    } finally {
      setCreating(false);
    }
  }

  return (
    <Card padding="lg">
      <CardHeader
        icon={<Link2 className="h-5 w-5" />}
        title="3 · Create a payment proposal"
        description="Adjust any field, check the proposal against your on-chain policy, then submit it for your approval. AI proposals always start as Pending approval."
      />

      <div className="mt-6 space-y-4">
        <Alert tone="warning" title="AI never auto-pays">
          Extracted values are only a suggestion. Confirm the recipient address, amount and description yourself.
          The proposal is evaluated against your on-chain policy and requires your explicit approval and wallet
          signature before any funds move.
        </Alert>

        {!hasTreasury ? (
          <Alert tone="info">
            Create a treasury first to preview and submit payment proposals.{" "}
            <Link href="/treasury" className="font-semibold underline underline-offset-4">
              Go to Treasury
            </Link>
          </Alert>
        ) : null}

        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Recipient Stellar address"
            htmlFor="ai-recipient"
            hint="Must be a valid Stellar account (G…) or contract (C…) address. Never guess this from an invoice."
            className="sm:col-span-2"
          >
            <Input
              id="ai-recipient"
              className="font-mono text-sm"
              placeholder="G…"
              value={form.recipient}
              onChange={(event) => {
                updateField({ recipient: event.target.value });
                setPreview(null);
              }}
            />
          </Field>
          <Field
            label={`Amount (${assetCode})`}
            htmlFor="ai-amount"
            hint={form.amountNote ?? "Enter the amount in treasury asset units, up to 7 decimal places."}
          >
            <Input
              id="ai-amount"
              inputMode="decimal"
              placeholder="0.00"
              value={form.amount}
              onChange={(event) => {
                updateField({ amount: event.target.value });
                setPreview(null);
              }}
            />
          </Field>
          <Field
            label="Invoice reference"
            htmlFor="ai-invoice-ref"
            optional
            hint="Stored with the proposal for reconciliation. Maximum 120 characters."
          >
            <Input
              id="ai-invoice-ref"
              placeholder="INV-1042"
              value={form.invoiceReference}
              onChange={(event) => updateField({ invoiceReference: event.target.value })}
            />
          </Field>
          <Field
            label="Description"
            htmlFor="ai-description"
            hint="Shown on-chain with the payment. Up to 140 bytes."
            className="sm:col-span-2"
          >
            <Input
              id="ai-description"
              placeholder="Invoice payment"
              value={form.description}
              onChange={(event) => updateField({ description: event.target.value })}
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
              <Badge tone="dark">AI proposals always need approval</Badge>
            </div>
            <div className="mt-3 space-y-1 text-sm leading-5 text-body">
              <p>
                Remaining today: <span className="font-semibold text-ink">{formatAmount(preview.remainingTodayStroops)} {assetCode}</span>{" "}
                · Hour UTC: <span className="font-semibold text-ink">{preview.hourUtc}</span>
              </p>
              {preview.violations.length > 0 ? (
                <ul className="list-disc space-y-1 pl-5 text-negative-darkest">
                  {preview.violations.map((violation) => (
                    <li key={violation.code}>{violation.message}</li>
                  ))}
                </ul>
              ) : null}
            </div>
          </div>
        ) : null}

        {createError ? (
          <Alert tone="error" title="Could not create proposal">
            {createError}
          </Alert>
        ) : null}

        {created ? (
          <Alert tone="success" title={created.idempotent ? "Existing proposal returned" : "Payment proposal created"}>
            <p>
              {formatAmount(created.payment.amountStroops)} {created.payment.assetCode} to{" "}
              <span className="font-mono">{shortenAddress(created.payment.recipient, 6, 6)}</span> is{" "}
              <strong>{created.payment.status === "PENDING_APPROVAL" ? "pending your approval" : created.payment.status}</strong>.
              Nothing has been sent on-chain yet.
            </p>
            <p className="mt-2">
              <Link href="/payments" className={buttonClasses("primary", "sm")}>
                Review & approve in Payment Executions
              </Link>
            </p>
          </Alert>
        ) : null}

        <div className="flex flex-col-reverse gap-3 border-t border-ink/10 pt-5 sm:flex-row sm:justify-end">
          <Button
            variant="secondary"
            onClick={handlePreview}
            loading={previewing}
            disabled={
              !hasTreasury ||
              form.recipient.trim().length === 0 ||
              form.amount.trim().length === 0 ||
              creating
            }
          >
            {!previewing ? <RefreshCw className="h-4 w-4" aria-hidden="true" /> : null}
            Check against policy
          </Button>
          <Button
            onClick={handleCreate}
            loading={creating}
            disabled={
              !hasTreasury ||
              form.recipient.trim().length === 0 ||
              form.amount.trim().length === 0 ||
              form.description.trim().length === 0 ||
              previewing
            }
          >
            {!creating ? <CheckCircle2 className="h-4 w-4" aria-hidden="true" /> : null}
            Create AI payment proposal
          </Button>
        </div>
      </div>
    </Card>
  );
}
